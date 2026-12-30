import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ImportResult, ImportScan } from '@shared/ipc-types';
import { maskForModel } from '@shared/mask';
import {
  addMessage,
  deleteImportedFrom,
  getProjectContext,
  insertImportedChat,
  importedInfo,
  isImported,
  projectForFolder,
  setImportedCount,
  listProjects,
  renameProject,
  setProjectMemoryNotes,
  setProjectNotes,
  getSetting,
  setSetting,
  transaction,
} from '../store/db';
import { readAntigravity, readClaudeCode, readCodex, SOURCE_LABEL, type ImportedChat, type SourceId } from './sources';
import { encodeFolder, readClaudeMemories, renderNotes } from './memories';
import { adoptLegacyMemories, importMemory, removeImported } from '../store/memory';
import { importProfiles } from './profile';
import { importProjectRules } from './rules';

const READERS: Record<SourceId, (home: string) => Promise<ImportedChat[]> | ImportedChat[]> = {
  'claude-code': readClaudeCode,
  codex: readCodex,
  antigravity: readAntigravity,
};

/** Size and time of the files a source keeps its history in; unchanged means nothing new to read. */
function sourceStamp(source: SourceId, home: string): string | null {
  // Only the Antigravity reader is synchronous and slow on a large database; the others stream their files.
  if (source !== 'antigravity') return null;
  try {
    const st = fs.statSync(path.join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db'));
    return `${st.size}:${Math.round(st.mtimeMs)}`;
  } catch {
    return null;
  }
}

async function readAll(home: string, onlyChanged = false): Promise<Array<{ source: SourceId; chats: ImportedChat[]; error?: string }>> {
  return Promise.all(
    (Object.keys(READERS) as SourceId[]).map(async (source) => {
      try {
        const stamp = sourceStamp(source, home);
        if (onlyChanged && stamp && getSetting(`import.stamp.${source}`) === stamp) return { source, chats: [] };
        const chats = await READERS[source](home);
        if (stamp) setSetting(`import.stamp.${source}`, stamp);
        return { source, chats };
      } catch (e) {
        return { source, chats: [], error: (e as Error).message };
      }
    }),
  );
}

/**
 * The project folder a chat belongs to: worktrees map to their repository; throwaway scratch and
 * temp folders, and relative or unknown paths, mean no project.
 */
export function projectFolder(folder: string | null, home: string): string | null {
  if (!folder || !path.isAbsolute(folder)) return null;
  let f = path.normalize(folder).replace(/[\\/]+$/, '');
  // A drive root (C:\) or the filesystem root is where a terminal started, not a project.
  if (/^[a-z]:$/i.test(f) || f === '') return null;
  // Scratch, temp and installed-program folders (all under AppData) are not projects.
  if (/scratch-workspaces|[\\/]AppData(?:[\\/]|$)/i.test(f)) return null;
  const wt = f.split(/[\\/]\.claude[\\/]worktrees[\\/]/i);
  if (wt.length > 1) f = wt[0]!;
  // Windows' own folders and the AI tools' data folders are where terminals start, not projects.
  if (/^[a-z]:[\\/]windows(?:[\\/]|$)/i.test(f)) return null;
  if (/[\\/]\.(?:gemini|codex|claude|kodawa|local[\\/]share[\\/]opencode)(?:[\\/]|$)/i.test(f)) return null;
  return f || (home ? path.normalize(home) : null);
}

/** The folder's own name, as Claude shows it (the home folder is the user name, e.g. "alex"). */
export function projectName(folder: string): string {
  return path.basename(path.normalize(folder)) || folder;
}

/** A project name, with the parent folder added when another project already uses the plain name. */
function uniqueName(folder: string): string {
  const name = projectName(folder);
  const taken = listProjects().some((p) => p.name.toLowerCase() === name.toLowerCase());
  return taken ? `${path.basename(path.dirname(folder))}/${name}` : name;
}

export async function scanImports(home = os.homedir()): Promise<ImportScan> {
  const all = await readAll(home);
  return all.map(({ source, chats, error }) => ({
    source,
    label: SOURCE_LABEL[source],
    total: chats.length,
    fresh: chats.filter((c) => !isImported(c.key)).length,
    ...(error ? { error } : {}),
  }));
}

/** Imports every chat not imported before, grouped into one project per folder. */
export async function runImport(home = os.homedir(), onlyChanged = false): Promise<ImportResult> {
  const all = await readAll(home, onlyChanged);
  let imported = 0;
  let skipped = 0;
  const projects = new Set<string>();
  for (const { source, chats } of all) {
    for (const chat of chats) {
      if (isImported(chat.key)) {
        // A session that went on since the last import gets its new turns appended.
        const known = importedInfo(chat.key);
        if (known && known.count === null) setImportedCount(chat.key, chat.messages.length);
        else if (known && known.count !== null && chat.messages.length > known.count) {
          const added = chat.messages.slice(known.count);
          transaction(() => {
            for (const m of added) {
              addMessage({ chatId: known.chatId, role: m.role, content: maskForModel(m.text), modelId: m.role === 'assistant' ? `imported:${source}` : null, createdAt: m.at });
            }
            setImportedCount(chat.key, chat.messages.length);
          });
          imported++;
          continue;
        }
        skipped++;
        continue;
      }
      const folder = projectFolder(chat.folder, home);
      transaction(() => {
        let projectId: string | null = null;
        if (folder) {
          const p = projectForFolder(folder, () => uniqueName(folder));
          projectId = p?.id ?? null;
          if (p) projects.add(p.name);
        }
        const first = chat.messages[0]!.at;
        const last = chat.messages[chat.messages.length - 1]!.at;
        const chatId = insertImportedChat({
          sourceKey: chat.key,
          title: `${maskForModel(chat.title)}`,
          modelId: `imported:${source}`,
          projectId,
          createdAt: first,
          updatedAt: last,
        });
        chat.messages.forEach((m, i) => {
          addMessage({ chatId, role: m.role, content: maskForModel(m.text), modelId: m.role === 'assistant' ? `imported:${source}` : null, createdAt: Math.max(m.at, first + i) });
        });
        setImportedCount(chat.key, chat.messages.length);
      });
      imported++;
    }
  }
  return { imported, skipped, projects: [...projects].sort() };
}

/**
 * One-time tidy-up for chats imported by earlier versions: drops the Aider and opencode imports and
 * renames the old "Home folder" project to the folder's own name.
 */
export function tidyEarlierImports(): void {
  deleteImportedFrom(['aider', 'opencode']);
  for (const p of listProjects()) {
    // Only the project an old version named after the home folder.
    if (p.name === 'Home folder' && p.folder && path.normalize(p.folder).toLowerCase() === path.normalize(os.homedir()).toLowerCase()) renameProject(p.id, projectName(p.folder));
  }
}

/**
 * Copies Claude Code's per-folder memory into project notes (one project per folder). Notes without a
 * known folder become personal memories. Re-running refreshes them from the source.
 */
export function importClaudeMemories(home = os.homedir()): { projects: number; notes: number } {
  let projects = 0;
  let notes = 0;
  const byFolder = new Map<string, ReturnType<typeof readClaudeMemories>[number]['notes']>();
  const looseKeys: string[] = [];
  // Folder names Claude Code could not decode (spaces, dots, hyphens) are matched against known project folders.
  const known = new Map<string, string>();
  for (const p of listProjects()) if (p.folder) known.set(encodeFolder(p.folder).toLowerCase(), p.folder);
  const memories = readClaudeMemories(home).map((m) => ({ ...m, folder: m.folder ?? known.get(m.dirName.toLowerCase()) ?? null }));
  /** Notes with no folder are personal memories only when they come from scratch or home sessions, not from an unknown project. */
  const general = (m: (typeof memories)[number]) =>
    !projectFolder(m.folder, home) && (m.folder !== null || /scratch-workspaces|AppData/i.test(m.dirName) || m.dirName.toLowerCase() === encodeFolder(home).toLowerCase());
  // Notes saved by older versions had no origin row; claim them once so later imports can update them.
  adoptLegacyMemories(
    'claude-memory',
    memories
      .filter(general)
      .flatMap((m) => m.notes.map((n) => ({ key: n.name.replace(/[^a-z0-9]+/gi, '_').toLowerCase().slice(0, 60), value: `${n.description}${n.description ? ' ' : ''}${n.body}` }))),
  );
  const used = new Set<string>();
  for (const m of memories) {
    const folder = projectFolder(m.folder, home);
    if (!folder) {
      if (!general(m)) continue;
      for (const n of m.notes) {
        let key = n.name.replace(/[^a-z0-9]+/gi, '_').toLowerCase().slice(0, 60);
        // Two sessions with a note of the same name keep both instead of overwriting each other.
        if (used.has(key)) key = `${key.slice(0, 54)}_${createHash('sha1').update(m.dirName).digest('hex').slice(0, 5)}`;
        used.add(key);
        looseKeys.push(key);
        if (importMemory('claude-memory', key, `${n.description}${n.description ? ' ' : ''}${n.body}`) !== 'skipped-invalid') notes++;
      }
      continue;
    }
    // One project per folder, whatever the letter case in the encoded names.
    const same = [...byFolder.keys()].find((f) => f.toLowerCase() === folder.toLowerCase()) ?? folder;
    byFolder.set(same, [...(byFolder.get(same) ?? []), ...m.notes]);
  }
  for (const [folder, list] of byFolder) {
    const p = projectForFolder(folder, () => uniqueName(folder));
    if (!p) continue;
    const rendered = renderNotes(list);
    const ctx = getProjectContext(p.id);
    // Older versions wrote the import into the user's own notes; move it out once, keeping anything the user wrote.
    if (ctx && !ctx.memoryNotes && ctx.notes.trim() && ctx.notes.trim() === rendered.trim()) setProjectNotes(p.id, '');
    setProjectMemoryNotes(p.id, rendered);
    projects++;
    notes += list.length;
  }
  // Folders whose Claude Code memory is gone lose the imported copy too.
  const live = new Set([...byFolder.keys()].map((f) => f.toLowerCase()));
  for (const p of listProjects()) {
    if (p.folder && p.memoryChars > 0 && !live.has(p.folder.toLowerCase())) setProjectMemoryNotes(p.id, '');
  }
  removeImported('claude-memory', looseKeys);
  return { projects, notes };
}

/** Imports new chats and refreshes Claude memories on every start, like a sync. Returns new chats. */
export async function syncImports(): Promise<number> {
  // Each step on its own: one that fails (a locked file, an odd format) must not skip the rest.
  const step = <T>(fn: () => T, fallback: T): T => {
    try {
      return fn();
    } catch (e) {
      console.warn('Import step failed:', (e as Error).message);
      return fallback;
    }
  };
  step(() => tidyEarlierImports(), undefined);
  const n = (await runImport(os.homedir(), true).catch(() => ({ imported: 0 }))).imported;
  step(() => importClaudeMemories(), { projects: 0, notes: 0 });
  step(() => importProjectRules(), 0);
  step(() => importProfiles(), null);
  return n;
}
