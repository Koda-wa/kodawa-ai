import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { maskForModel } from '@shared/mask';
import type { DatabaseSync } from 'node:sqlite';
import type { MemoryEntry } from '@shared/ipc-types';
import type { Tool } from '../tools/types';

let db: DatabaseSync | null = null;
const KEY_RE = /^[a-z][a-z0-9_]{0,63}$/;
const MAX_VALUE = 2000;
/** Values that look like credentials are refused. */
const SECRET_LIKE = /(?:AKIA|ASIA)[0-9A-Z]{16}|\bsk-[A-Za-z0-9_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:password|passwd)\s*[:=]/i;

export function looksSecret(text: string): boolean {
  return SECRET_LIKE.test(text);
}

export function initMemory(database: DatabaseSync): void {
  db = database;
  db.exec('CREATE TABLE IF NOT EXISTS memories (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)');
  // Same table as the app's settings; created here too for a memory store opened on its own (tests).
  db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  // Where an imported memory came from (and its text then), and imported memories the user chose to forget.
  db.exec('CREATE TABLE IF NOT EXISTS memory_origin (key TEXT PRIMARY KEY, source TEXT NOT NULL, hash TEXT NOT NULL, imported_at INTEGER NOT NULL)');
  db.exec('CREATE TABLE IF NOT EXISTS memory_tombstones (key TEXT PRIMARY KEY, source TEXT NOT NULL, deleted_at INTEGER NOT NULL)');
}

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');

function normalKey(key: string): string {
  return key.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_');
}

function conn(): DatabaseSync {
  if (!db) throw new Error('memory store not open');
  return db;
}

export function listMemories(): MemoryEntry[] {
  return (conn().prepare('SELECT key, value, updated_at FROM memories ORDER BY key').all() as Array<{ key: string; value: string; updated_at: number }>).map(
    (r) => ({ key: r.key, value: r.value, updatedAt: r.updated_at }),
  );
}

export function saveMemory(key: string, value: string): void {
  const k = normalKey(key);
  if (!KEY_RE.test(k)) throw new Error('Memory key must be short snake_case, e.g. jee_plan.');
  const v = value.trim();
  if (!v) throw new Error('Memory value is empty.');
  if (v.length > MAX_VALUE) throw new Error(`Memory value is longer than ${MAX_VALUE} characters.`);
  conn().prepare('INSERT INTO memories (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(k, v, Date.now());
  // Saving on purpose brings a forgotten key back, and makes the memory the user's: importers leave it alone.
  conn().prepare('DELETE FROM memory_tombstones WHERE key = ?').run(k);
  conn().prepare('DELETE FROM memory_origin WHERE key = ?').run(k);
}

/** Deletes a memory. An imported one is remembered as forgotten, so the next import does not bring it back. */
export function deleteMemory(rawKey: string): void {
  const key = normalKey(rawKey);
  const origin = conn().prepare('SELECT source FROM memory_origin WHERE key = ?').get(key) as { source: string } | undefined;
  if (origin) {
    conn().prepare('INSERT OR REPLACE INTO memory_tombstones (key, source, deleted_at) VALUES (?, ?, ?)').run(key, origin.source, Date.now());
    conn().prepare('DELETE FROM memory_origin WHERE key = ?').run(key);
  }
  conn().prepare('DELETE FROM memories WHERE key = ?').run(key);
}

export type ImportOutcome = 'added' | 'updated' | 'unchanged' | 'skipped-deleted' | 'skipped-edited' | 'skipped-invalid';

/**
 * Saves a memory that comes from an importer. It never brings back a memory the user forgot, and never
 * overwrites one the user (or the AI) changed since the last import.
 */
export function importMemory(source: string, key: string, value: string): ImportOutcome {
  const k = normalKey(key);
  // Imported text goes into every prompt, so secrets in it are masked first.
  const v = maskForModel(value).trim().slice(0, MAX_VALUE);
  if (!KEY_RE.test(k) || !v || looksSecret(v)) return 'skipped-invalid';
  if (conn().prepare('SELECT 1 FROM memory_tombstones WHERE key = ?').get(k)) return 'skipped-deleted';
  const row = conn().prepare('SELECT value FROM memories WHERE key = ?').get(k) as { value: string } | undefined;
  const origin = conn().prepare('SELECT hash FROM memory_origin WHERE key = ?').get(k) as { hash: string } | undefined;
  const now = Date.now();
  const claim = () => conn().prepare('INSERT OR REPLACE INTO memory_origin (key, source, hash, imported_at) VALUES (?, ?, ?, ?)').run(k, source, hashOf(v), now);
  if (!row) {
    conn().prepare('INSERT INTO memories (key, value, updated_at) VALUES (?, ?, ?)').run(k, v, now);
    claim();
    return 'added';
  }
  if (row.value === v) {
    if (!origin) claim();
    return 'unchanged';
  }
  if (!origin || origin.hash !== hashOf(row.value)) return 'skipped-edited';
  conn().prepare('UPDATE memories SET value = ?, updated_at = ? WHERE key = ?').run(v, now, k);
  claim();
  return 'updated';
}

/**
 * Once per source, claims memories an older version's importer saved before origins were tracked: only rows
 * whose text is exactly what the importer would write now, so nothing the user or the AI wrote is taken.
 */
export function adoptLegacyMemories(source: string, entries: Array<{ key: string; value: string }>): void {
  const flag = `memory.adopted.${source}`;
  if (conn().prepare('SELECT 1 FROM settings WHERE key = ?').get(flag)) return;
  const now = Date.now();
  for (const e of entries) {
    const key = normalKey(e.key);
    const row = conn().prepare('SELECT value FROM memories WHERE key = ?').get(key) as { value: string } | undefined;
    if (!row || row.value !== maskForModel(e.value).trim().slice(0, MAX_VALUE)) continue;
    if (conn().prepare('SELECT 1 FROM memory_origin WHERE key = ?').get(key)) continue;
    conn().prepare('INSERT INTO memory_origin (key, source, hash, imported_at) VALUES (?, ?, ?, ?)').run(key, source, hashOf(row.value), now);
  }
  conn().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(flag, String(now));
}

/** Removes memories an importer added earlier that its source no longer has, unless the user changed them. */
export function removeImported(source: string, keep: string[]): number {
  const keepSet = new Set(keep.map(normalKey));
  const rows = conn()
    .prepare('SELECT o.key AS key, o.hash AS hash, m.value AS value FROM memory_origin o LEFT JOIN memories m ON m.key = o.key WHERE o.source = ?')
    .all(source) as Array<{ key: string; hash: string; value: string | null }>;
  let removed = 0;
  for (const r of rows) {
    if (keepSet.has(r.key)) continue;
    if (r.value !== null && hashOf(r.value) !== r.hash) continue;
    conn().prepare('DELETE FROM memories WHERE key = ?').run(r.key);
    conn().prepare('DELETE FROM memory_origin WHERE key = ?').run(r.key);
    removed++;
  }
  return removed;
}

/** Memory block for the system prompt. */
const MEMORY_PROMPT_MAX = 14_000;

/** Memory block for the system prompt, newest first, within a size budget. */
export function memoryPrompt(): string {
  const list = listMemories().sort((a, b) => b.updatedAt - a.updatedAt);
  if (!list.length) return '';
  const lines: string[] = [];
  let size = 0;
  for (const m of list) {
    const line = `- ${m.key}: ${m.value}`;
    if (size + line.length > MEMORY_PROMPT_MAX) {
      lines.push(`(${list.length - lines.length} older memories not shown; ask the user or check Settings if needed)`);
      break;
    }
    lines.push(line);
    size += line.length + 1;
  }
  return ['What you remember about the user (saved memories):', ...lines].join('\n');
}

export function memoryTools(): Tool[] {
  return [
    {
      name: 'memory_save',
      title: 'Remember',
      description: 'Save or update a long-term memory about the user (a durable fact or preference). Never store passwords, keys or tokens.',
      inputSchema: {
        type: 'object',
        properties: { key: { type: 'string', description: 'snake_case, e.g. favourite_editor' }, value: { type: 'string' } },
        required: ['key', 'value'],
        additionalProperties: false,
      },
      summarize: (i) => `Remembered ${String(i.key)}`,
      run: async (i) => {
        if (SECRET_LIKE.test(String(i.value))) {
          return { text: 'Not saved: memories must not hold passwords, keys or tokens.', isError: true };
        }
        saveMemory(String(i.key), String(i.value));
        return { text: 'Saved.' };
      },
    },
    {
      name: 'memory_delete',
      title: 'Forget',
      description: 'Delete a saved memory by key.',
      inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'], additionalProperties: false },
      summarize: (i) => `Forgot ${String(i.key)}`,
      run: async (i) => {
        deleteMemory(String(i.key));
        return { text: 'Deleted.' };
      },
    },
  ];
}

/** Copies the memories saved in LibreChat (its MongoDB in Docker) into this app. */
export function importLibreChatMemories(): Promise<{ ok: boolean; message: string }> {
  const script = 'print(JSON.stringify(db.memoryentries.find({}, {key:1, value:1, _id:0}).toArray()))';
  return new Promise((resolve) => {
    execFile('docker', ['exec', 'chat-mongodb', 'mongosh', '--quiet', 'LibreChat', '--eval', script], { windowsHide: true, timeout: 30_000 }, (err, stdout) => {
      if (err) return resolve({ ok: false, message: 'Could not reach LibreChat. Start LibreChat (Docker) first, then try again.' });
      try {
        const rows = JSON.parse(stdout.trim().split('\n').pop() ?? '[]') as Array<{ key: string; value: string }>;
        let n = 0;
        for (const r of rows) {
          // Imported like any other source: forgotten or edited memories stay as the user left them.
          const outcome = importMemory('librechat', String(r.key ?? ''), String(r.value ?? ''));
          if (outcome === 'added' || outcome === 'updated' || outcome === 'unchanged') n++;
        }
        resolve({ ok: true, message: `Imported ${n} of ${rows.length} memories.` });
      } catch {
        resolve({ ok: false, message: 'LibreChat answered in an unexpected format.' });
      }
    });
  });
}
