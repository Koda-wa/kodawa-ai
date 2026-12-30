import fs from 'node:fs/promises';
import type { ChangedFile, FileChangeDetail } from '@shared/ipc-types';
import { countChanges, diffLines } from '@shared/diff';
import { database } from '../store/db';
import { emitPane } from './events';

/** Larger files are still written; they are just not kept for the Changes pane. */
const MAX_KEEP = 2 * 1024 * 1024;

const utf8 = new TextDecoder('utf-8', { fatal: true });

/** The bytes when they are valid UTF-8 text small enough to keep; undefined for binary, other encodings and big files. */
export function snapshotOf(buf: Buffer): Buffer | undefined {
  if (buf.length > MAX_KEEP || buf.subarray(0, 8000).includes(0)) return undefined;
  try {
    utf8.decode(buf);
    return buf;
  } catch {
    return undefined;
  }
}

/** File bytes for the Changes pane: null when the file does not exist, undefined when it is not UTF-8 text or too big to keep. */
export async function readForChanges(file: string): Promise<Buffer | null | undefined> {
  try {
    const st = await fs.stat(file);
    if (!st.isFile() || st.size > MAX_KEEP) return undefined;
    return snapshotOf(await fs.readFile(file));
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined;
  }
}

interface Row {
  path: string;
  before: Uint8Array | null;
  after: Uint8Array;
  broken: number;
  unrestorable: number;
}

/** Bits of the `broken` column: someone else changed the file between the AI's writes, and the AI's latest write was not kept. */
const OUTSIDE = 1;
const STALE = 2;

const toBuf = (v: Uint8Array | string): Buffer => (typeof v === 'string' ? Buffer.from(v, 'utf8') : Buffer.from(v));
const text = (v: Uint8Array | null): string | null => (v === null ? null : utf8.decode(v));

function rowFor(chatId: string, file: string): Row | undefined {
  return database().prepare('SELECT path, before, after, broken, unrestorable FROM file_changes WHERE chat_id = ? AND file_key = ?').get(chatId, file.toLowerCase()) as
    | Row
    | undefined;
}

/**
 * Remembers one write by the AI. A chat keeps one row per file: the bytes from before its first write and the bytes after its
 * latest one. `before` is undefined when the file was not readable as UTF-8 text; such a write is not offered for diff or revert,
 * and a file that already has a row is marked as no longer a clean chain of the AI's writes. A skipped first write leaves a marker row:
 * the file is listed as changed, has no diff and cannot be reverted.
 */
export function recordChange(chatId: string, file: string, before: Uint8Array | string | null | undefined, after: Uint8Array | string): void {
  const afterBuf = snapshotOf(toBuf(after));
  const beforeBuf = before === undefined ? undefined : before === null ? null : snapshotOf(toBuf(before));
  const ex = rowFor(chatId, file);
  const db = database();
  const key = file.toLowerCase();
  if (!ex) {
    if (afterBuf === undefined || beforeBuf === undefined) {
      // The first write could not be kept. A marker row lets later writes join it instead of starting a chain that would restore the wrong content.
      db.prepare(
        'INSERT INTO file_changes (chat_id, file_key, path, before, after, added, removed, edits, broken, unrestorable, created_at) VALUES (?, ?, ?, NULL, ?, 0, 0, 1, 0, 1, ?)',
      ).run(chatId, key, file, Buffer.alloc(0), Date.now());
    } else {
      if (beforeBuf !== null && beforeBuf.equals(afterBuf)) return;
      const { added, removed } = countChanges(diffLines(beforeBuf ? utf8.decode(beforeBuf) : '', utf8.decode(afterBuf)));
      db.prepare(
        'INSERT INTO file_changes (chat_id, file_key, path, before, after, added, removed, edits, broken, unrestorable, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, 0, ?)',
      ).run(chatId, key, file, beforeBuf, afterBuf, added, removed, Date.now());
    }
  } else if (ex.unrestorable) {
    db.prepare('UPDATE file_changes SET path = ?, edits = edits + 1, created_at = ? WHERE chat_id = ? AND file_key = ?').run(file, Date.now(), chatId, key);
  } else if (afterBuf === undefined) {
    // The AI's own write could not be kept: the stored after is now behind the file, but nobody else touched it.
    db.prepare('UPDATE file_changes SET broken = broken | ?, edits = edits + 1, path = ?, created_at = ? WHERE chat_id = ? AND file_key = ?').run(
      STALE, file, Date.now(), chatId, key,
    );
  } else {
    // When the file was not as this chat's last write left it, someone else changed it in between, unless the difference is the
    // AI's own write that could not be kept.
    const intact = beforeBuf !== undefined && beforeBuf !== null && Buffer.from(ex.after).equals(beforeBuf);
    const outside = (ex.broken & OUTSIDE) !== 0 || (!intact && (ex.broken & STALE) === 0);
    const { added, removed } = countChanges(diffLines(text(ex.before) ?? '', utf8.decode(afterBuf)));
    db.prepare('UPDATE file_changes SET path = ?, after = ?, added = ?, removed = ?, edits = edits + 1, broken = ?, created_at = ? WHERE chat_id = ? AND file_key = ?').run(
      file, afterBuf, added, removed, outside ? OUTSIDE : 0, Date.now(), chatId, key,
    );
  }
  emitPane({ type: 'changes', chatId });
}

export function listChanges(chatId: string): ChangedFile[] {
  const rows = database()
    .prepare('SELECT path, before IS NULL AND unrestorable = 0 AS created, added, removed, edits, broken, unrestorable, created_at FROM file_changes WHERE chat_id = ?')
    .all(chatId) as unknown as Array<{
      path: string; created: number; added: number; removed: number; edits: number; broken: number; unrestorable: number; created_at: number;
    }>;
  // A file written back to how it was has nothing left to show.
  return rows
    .filter((r) => r.added || r.removed || r.created || r.unrestorable)
    .map((r) => ({
      path: r.path, created: r.created === 1, added: r.added, removed: r.removed, edits: r.edits, updatedAt: r.created_at,
      broken: (r.broken & OUTSIDE) !== 0, unrestorable: r.unrestorable === 1, stale: (r.broken & STALE) !== 0,
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

async function inspect(chatId: string, file: string): Promise<{ row: Row; current: Buffer | null | undefined }> {
  const row = rowFor(chatId, file);
  if (!row) throw new Error('No changes recorded for this file.');
  return { row, current: await readForChanges(row.path) };
}

export async function changeDetail(chatId: string, file: string): Promise<FileChangeDetail> {
  const { row, current } = await inspect(chatId, file);
  return {
    path: row.path, before: text(row.before), after: utf8.decode(row.after), current: current ? utf8.decode(current) : null,
    broken: (row.broken & OUTSIDE) !== 0, unrestorable: row.unrestorable === 1, stale: (row.broken & STALE) !== 0,
  };
}

/** Puts the file back as it was before the AI's first write in this chat (removes it if the AI created it). */
export async function revertChange(chatId: string, file: string, force = false): Promise<{ ok: boolean; message: string }> {
  const { row, current } = await inspect(chatId, file);
  if (row.unrestorable) {
    return { ok: false, message: "The AI's first write to this file was not kept (it is not UTF-8 text or is too large), so the original cannot be restored." };
  }
  if (!force) {
    if (row.broken & STALE) {
      return {
        ok: false,
        message: "The AI's latest write to this file could not be kept (it is not UTF-8 text or is too large). Reverting puts back the version from before the chat.",
      };
    }
    if (row.broken & OUTSIDE) {
      return {
        ok: false,
        message:
          "The file was also changed outside the file tools between the AI's writes (by a command, another app or you). Reverting puts back the version from before the chat and loses those changes too.",
      };
    }
    if (!current || !current.equals(Buffer.from(row.after))) {
      return {
        ok: false,
        message: 'This file changed after the AI last wrote it. Reverting puts back the version from before the chat and loses those changes too.',
      };
    }
  }
  if (row.before === null) await fs.rm(row.path, { force: true });
  else await fs.writeFile(row.path, row.before);
  database().prepare('DELETE FROM file_changes WHERE chat_id = ? AND file_key = ?').run(chatId, file.toLowerCase());
  emitPane({ type: 'changes', chatId });
  return { ok: true, message: row.before === null ? 'Removed the file the AI created.' : 'Restored the file.' };
}
