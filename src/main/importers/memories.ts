import fs from 'node:fs';
import path from 'node:path';
import { maskForModel } from '@shared/mask';

/*
 * Claude Code keeps per-folder memory notes in ~/.claude/projects/<folder>/memory/*.md (front matter
 * with name, description and type, then the note). This reads them grouped by the folder they belong to.
 */

export interface FolderMemory {
  /** Folder from the sessions next to the notes; null when it is unknown. */
  folder: string | null;
  /** Claude Code's encoded folder name, e.g. "C--Users-alex-Desktop-Notes-App". */
  dirName: string;
  notes: Array<{ name: string; type: string; description: string; body: string }>;
}

function parseNote(md: string, fallbackName: string) {
  const fm = md.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  const meta: Record<string, string> = {};
  if (fm) {
    for (const line of fm[1]!.split(/\r?\n/)) {
      const kv = line.match(/^\s*(name|description|type):\s*(.*)$/);
      if (kv) meta[kv[1]!] = kv[2]!.trim();
    }
  }
  return {
    name: meta.name || fallbackName,
    type: meta.type || '',
    description: meta.description || '',
    body: (fm ? md.slice(fm[0].length) : md).trim(),
  };
}

/** How Claude Code names a folder: every character that is not a letter or digit becomes "-". */
export function encodeFolder(folder: string): string {
  return folder.replace(/[^a-zA-Z0-9]/g, '-');
}

/** A file's text in UTF-8 or UTF-16 (Windows PowerShell 5.1 writes UTF-16 with Out-File and >). */
export function readText(file: string): string {
  const b = fs.readFileSync(file);
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString('utf16le');
  if (b[0] === 0xfe && b[1] === 0xff) return Buffer.from(b.subarray(2)).swap16().toString('utf16le');
  return b.toString('utf8').replace(/^\uFEFF/, '');
}

/** The working folder recorded in one of the folder's session files. */
function folderOf(dir: string): string | null {
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.jsonl') || !fs.statSync(path.join(dir, f)).isFile()) continue;
    // The cwd appears in the first records; reading the start of the file is enough.
    const fd = fs.openSync(path.join(dir, f), 'r');
    try {
      const buf = Buffer.alloc(2 * 1024 * 1024);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      const m = buf.subarray(0, n).toString('utf8').match(/"cwd":"((?:[^"\\]|\\.)*)"/);
      if (m) return JSON.parse(`"${m[1]}"`) as string;
    } finally {
      fs.closeSync(fd);
    }
  }
  return null;
}

/** Claude Code names the folder after the path ("C--Users-alex-Desktop-Notes-App"); use it if it exists. */
export function folderFromName(name: string): string | null {
  const m = name.match(/^([A-Za-z])--(.+)$/);
  if (!m) return null;
  const candidate = `${m[1]}:\\${m[2]!.replace(/-/g, '\\')}`;
  return fs.existsSync(candidate) ? candidate : null;
}

export function readClaudeMemories(home: string): FolderMemory[] {
  const root = path.join(home, '.claude', 'projects');
  if (!fs.existsSync(root)) return [];
  const out: FolderMemory[] = [];
  for (const d of fs.readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const memDir = path.join(root, d.name, 'memory');
    if (!fs.existsSync(memDir)) continue;
    const notes = fs
      .readdirSync(memDir)
      .filter((f) => f.endsWith('.md') && f !== 'MEMORY.md')
      .sort()
      .flatMap((f) => {
        try {
          return [parseNote(maskForModel(readText(path.join(memDir, f))), f.replace(/\.md$/, ''))];
        } catch {
          return [];
        }
      });
    // The folder's name says where the project lives now; sessions may have started somewhere else.
    let folder: string | null = folderFromName(d.name);
    try {
      folder ??= folderOf(path.join(root, d.name));
    } catch {
      // No readable session file.
    }
    if (notes.length) out.push({ folder, dirName: d.name, notes });
  }
  return out;
}

/** Renders notes as one block of project notes for the system prompt. */
export function renderNotes(notes: FolderMemory['notes']): string {
  return notes
    .map((n) => `### ${n.name}${n.type ? ` (${n.type})` : ''}\n${n.description ? `${n.description}\n\n` : ''}${n.body}`)
    .join('\n\n---\n\n');
}
