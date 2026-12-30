import { maskForModel } from '@shared/mask';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { folderFromName } from './memories';

/*
 * Readers for chat histories other AI tools keep on this PC. Each one returns plain conversations:
 * the user's messages and the assistant's text replies (tool output is left out), plus the folder
 * the conversation was about, so chats can be grouped by project.
 */

export interface ImportedMessage {
  role: 'user' | 'assistant';
  text: string;
  at: number;
}

export interface ImportedChat {
  /** Stable id across runs, so a second import skips what is already there. */
  key: string;
  source: SourceId;
  title: string;
  folder: string | null;
  messages: ImportedMessage[];
}

export type SourceId = 'claude-code' | 'codex' | 'antigravity';

export const SOURCE_LABEL: Record<SourceId, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex CLI',
  antigravity: 'Antigravity',
};

const MAX_TEXT = 20_000;
const clip = (s: string) => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}\n[... shortened on import]` : s);
const time = (v: unknown, fallback: number) => {
  const t = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(String(v ?? ''));
  return Number.isFinite(t) && t > 0 ? t : fallback;
};
const titleFrom = (text: string) => {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 70 ? `${t.slice(0, 67)}...` : t || 'Imported chat';
};

async function* jsonLines(file: string): AsyncGenerator<Record<string, unknown>> {
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    try {
      yield JSON.parse(line) as Record<string, unknown>;
    } catch {
      // Skip a broken line.
    }
  }
}

/** Merges consecutive messages from the same role. */
function pushMessage(list: ImportedMessage[], role: ImportedMessage['role'], text: string, at: number): void {
  const t = text.trim();
  if (!t) return;
  const last = list[list.length - 1];
  if (last && last.role === role) last.text = `${last.text}\n\n${t}`;
  else list.push({ role, text: t, at });
}

function finish(chat: Omit<ImportedChat, 'messages'> & { messages: ImportedMessage[] }): ImportedChat | null {
  // Mask before shortening, so a secret cut in half by the limit is not stored raw.
  const messages = chat.messages.filter((m) => m.text).map((m) => ({ ...m, text: clip(maskForModel(m.text)) }));
  if (!messages.some((m) => m.role === 'user')) return null;
  return { ...chat, messages };
}

// --- Claude Code: ~/.claude/projects/<folder>/<session>.jsonl --------------------------------------

/** Text the harness adds to user turns, not typed by the user. */
const INJECTED =
  /^\s*<(?:system-reminder|command-name|command-message|command-args|local-command-stdout|local-command-stderr|user-prompt-submit-hook|ide_opened_file|ide_selection|ide_diagnostics)/;

/** The user's own text in a Claude Code user record: blocks the harness injected are dropped one by one. */
function userText(content: unknown): string {
  if (typeof content === 'string') return INJECTED.test(content) ? '' : content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b?.type === 'text' && !INJECTED.test(String(b.text ?? '')))
    .map((b) => String(b.text ?? ''))
    .join('\n');
}

export async function readClaudeCode(home: string): Promise<ImportedChat[]> {
  const root = path.join(home, '.claude', 'projects');
  if (!fs.existsSync(root)) return [];
  const out: ImportedChat[] = [];
  for (const dir of fs.readdirSync(root, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    let files: fs.Dirent[];
    try {
      files = fs.readdirSync(path.join(root, dir.name), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of files) {
      const f = entry.name;
      if (!entry.isFile() || !f.endsWith('.jsonl')) continue;
      // One unreadable session must not stop the others.
      try {
        const messages: ImportedMessage[] = [];
        let folder: string | null = null;
        let title = '';
        let firstUser = '';
        const seen = new Set<string>();
        for await (const r of jsonLines(path.join(root, dir.name, f))) {
          if (typeof r.uuid === 'string') {
            if (seen.has(r.uuid)) continue;
            seen.add(r.uuid);
          }
          if (!folder && typeof r.cwd === 'string') folder = r.cwd;
          if (r.type === 'custom-title' && typeof r.customTitle === 'string') title = r.customTitle;
          else if (r.type === 'ai-title' && typeof r.aiTitle === 'string' && !title) title = r.aiTitle;
          if (r.isSidechain || r.isMeta || r.isCompactSummary) continue;
          const at = time(r.timestamp, Date.now());
          const content = (r.message as { content?: unknown } | undefined)?.content;
          if (r.type === 'user') {
            const text = userText(content);
            if (!text.trim()) continue;
            if (!firstUser) firstUser = text;
            pushMessage(messages, 'user', text, at);
          } else if (r.type === 'assistant' && Array.isArray(content)) {
            const text = content
              .filter((b) => b?.type === 'text')
              .map((b) => String(b.text ?? ''))
              .join('\n');
            pushMessage(messages, 'assistant', text, at);
          }
        }
        const chat = finish({
          key: `claude-code:${f.replace(/\.jsonl$/, '')}`,
          source: 'claude-code',
          title: title || titleFrom(firstUser),
          folder: folderFromName(dir.name) ?? folder,
          messages,
        });
        if (chat) out.push(chat);
      } catch {
        // Skip this session.
      }
    }
  }
  return out;
}

// --- Codex CLI: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl -----------------------------------------

const CODEX_INJECTED = /^\s*(?:<environment_context>|<user_instructions>|<permissions|# AGENTS\.md|<INSTRUCTIONS>)/;

function walk(dir: string, ext: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, ext));
    else if (e.name.endsWith(ext)) out.push(p);
  }
  return out;
}

export async function readCodex(home: string): Promise<ImportedChat[]> {
  const out: ImportedChat[] = [];
  for (const file of walk(path.join(home, '.codex', 'sessions'), '.jsonl')) {
    const messages: ImportedMessage[] = [];
    let folder: string | null = null;
    let id = path.basename(file, '.jsonl');
    let firstUser = '';
    for await (const r of jsonLines(file)) {
      const p = (r.payload ?? {}) as Record<string, unknown>;
      if (r.type === 'session_meta') {
        if (typeof p.cwd === 'string') folder = p.cwd;
        if (typeof p.id === 'string') id = p.id;
        continue;
      }
      if (r.type !== 'response_item' || p.type !== 'message') continue;
      const role = p.role === 'user' ? 'user' : p.role === 'assistant' ? 'assistant' : null;
      if (!role) continue;
      const text = (Array.isArray(p.content) ? p.content : [])
        .filter((c: { type?: string }) => c?.type === 'input_text' || c?.type === 'output_text' || c?.type === 'text')
        .map((c: { text?: string }) => c.text ?? '')
        .join('\n');
      if (role === 'user' && CODEX_INJECTED.test(text)) continue;
      if (role === 'user' && !firstUser) firstUser = text;
      pushMessage(messages, role, text, time(r.timestamp, Date.now()));
    }
    const chat = finish({ key: `codex:${id}`, source: 'codex', title: titleFrom(firstUser), folder, messages });
    if (chat) out.push(chat);
  }
  return out;
}

// --- Antigravity CLI: ~/.gemini/antigravity-cli/conversation_summaries.db -----------------------------

function fileUriToPath(uri: string): string | null {
  try {
    const u = new URL(uri);
    if (u.protocol !== 'file:') return null;
    return decodeURIComponent(u.pathname)
      .replace(/^\/([A-Za-z]:)/, '$1')
      .replace(/\//g, '\\');
  } catch {
    return null;
  }
}

/** Splits one text body into per-step pieces using [[stepIndex, byteOffset], ...]. */
export function splitByOffsets(body: string, offsetsJson: string): Array<{ step: number; text: string }> {
  if (!body) return [];
  let offsets: Array<[number, number]>;
  try {
    offsets = JSON.parse(offsetsJson) as Array<[number, number]>;
  } catch {
    return [{ step: 0, text: body }];
  }
  if (!Array.isArray(offsets) || offsets.length === 0) return [{ step: 0, text: body }];
  const bytes = Buffer.from(body, 'utf8');
  return offsets.map(([step, start], i) => ({
    step,
    text: bytes
      .subarray(start, i + 1 < offsets.length ? offsets[i + 1]![1] : bytes.length)
      .toString('utf8')
      .trim(),
  }));
}

export function readAntigravity(home: string): ImportedChat[] {
  const file = path.join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db');
  if (!fs.existsSync(file)) return [];
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const summaries = db
      .prepare('SELECT conversation_id AS id, title, workspace_uris AS ws, last_modified_time AS t FROM conversation_summaries')
      .all() as Array<{ id: string; title: string | null; ws: string | null; t: string | null }>;
    // FTS content columns: c0 conversation_id, c1 chunk_index, c8 user offsets, c9 agent offsets, c13 user body, c14 agent body.
    const chunks = db.prepare(
      'SELECT c1 AS idx, c8 AS uoff, c9 AS aoff, c13 AS ub, c14 AS ab FROM conversations_fts_content WHERE c0 = ? AND c1 >= 0 ORDER BY c1',
    );
    const out: ImportedChat[] = [];
    for (const s of summaries) {
      const at = time(s.t, Date.now());
      const pieces: Array<{ step: number; role: ImportedMessage['role']; text: string }> = [];
      for (const c of chunks.all(s.id) as Array<{ uoff: string | Uint8Array | null; aoff: string | Uint8Array | null; ub: string | null; ab: string | null }>) {
        const asText = (v: string | Uint8Array | null) => (v == null ? '' : typeof v === 'string' ? v : Buffer.from(v).toString('utf8'));
        for (const p of splitByOffsets(c.ub ?? '', asText(c.uoff))) pieces.push({ ...p, role: 'user' });
        for (const p of splitByOffsets(c.ab ?? '', asText(c.aoff))) pieces.push({ ...p, role: 'assistant' });
      }
      pieces.sort((a, b) => a.step - b.step);
      const messages: ImportedMessage[] = [];
      for (const p of pieces) pushMessage(messages, p.role, p.text, at);
      let folder: string | null = null;
      try {
        const uris = JSON.parse(s.ws ?? '[]') as string[];
        folder = uris.map(fileUriToPath).find(Boolean) ?? null;
      } catch {
        folder = null;
      }
      const firstUser = messages.find((m) => m.role === 'user')?.text ?? '';
      const chat = finish({ key: `antigravity:${s.id}`, source: 'antigravity', title: s.title?.trim() || titleFrom(firstUser), folder, messages });
      if (chat) out.push(chat);
    }
    return out;
  } finally {
    db.close();
  }
}
