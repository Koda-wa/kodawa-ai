import fs from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import os from 'node:os';
import path from 'node:path';
import { MASK_MARK, maskForModel } from '@shared/mask';
import type { Tool } from './types';
import { readForChanges, recordChange, snapshotOf } from '../panes/changes';

const MAX_READ = 200_000;
const MAX_MATCHES = 200;
const MAX_FILES = 20_000;
const MAX_SEARCH_BYTES = 1_000_000;
const MASKED_WRITE =
  'The text contains a [REDACTED] placeholder for a hidden secret. Writing it would destroy the real value; change the lines around the secret instead.';
const SKIP_DIRS = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', 'dist', 'out', 'release', '.next', 'build', 'target']);

/** Reads up to `max` characters of a text file without loading huge files whole; UTF-16 files are decoded. */
export async function readTextFile(file: string, max: number): Promise<{ text: string; truncated: boolean; binary: boolean }> {
  const fh = await fs.open(file, 'r');
  try {
    const size = (await fh.stat()).size;
    const buf = Buffer.alloc(Math.min(size, max * 2 + 4));
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const bytes = buf.subarray(0, bytesRead);
    let text: string;
    if (bytes[0] === 0xff && bytes[1] === 0xfe) text = bytes.subarray(2).toString('utf16le');
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = Buffer.from(bytes.subarray(2)).swap16().toString('utf16le');
    else {
      if (bytes.subarray(0, 8000).includes(0)) return { text: '', truncated: false, binary: true };
      text = bytes.toString('utf8').replace(/^\uFEFF/, '');
    }
    const truncated = text.length > max || bytesRead < size;
    return { text: text.length > max ? text.slice(0, max) : text, truncated, binary: false };
  } finally {
    await fh.close();
  }
}

/** Keeps the write for the Changes pane; a failure there never fails the write itself. */
function remember(chatId: string, file: string, before: Buffer | null | undefined, after: string): void {
  try {
    recordChange(chatId, file, before, after);
  } catch {
    // Only the Changes pane misses this write.
  }
}

/** True when the root is a plain \\host\share path and the resolved path stays on that same share. */
function underUncRoot(root: string, full: string): boolean {
  const share = /^\\\\[^\\/?.][^\\/]*\\[^\\/]+/.exec(path.resolve(root));
  return !!share && (full.toLowerCase() + '\\').startsWith(share[0].toLowerCase() + '\\');
}

/** Absolute paths are used as they are; relative ones start in the working folder. */
export function resolvePath(root: string, p: string): string {
  const raw = (p || '.').replace(/^@(?=~)/, '');
  // A tab or newline in a path is almost always "C:\new\test" read as JSON escapes; ask for a clean path.
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f]/.test(raw)) throw new Error('The path contains a control character. Write Windows paths with forward slashes (C:/Users/...) or doubled backslashes.');
  // Network paths could leak the Windows login to another machine.
  if (/^(\\\\|\/\/)/.test(raw)) throw new Error('Network (UNC) paths are not allowed. Copy the file to this PC first.');
  // "~" is the user's home folder, as in many skills and shells.
  const expanded = raw === '~' ? os.homedir() : /^~[\\/]/.test(raw) ? path.join(os.homedir(), raw.slice(2)) : raw;
  const full = path.resolve(root, expanded);
  // Windows treats mixed separators such as "/\\host\\share" as a network path too; judge the resolved form.
  if (/^[\\/]{2}/.test(full) && !underUncRoot(root, full)) throw new Error('Network (UNC) paths are not allowed. Copy the file to this PC first.');
  return full;
}

function countOf(haystack: string, needle: string): number {
  let n = 0;
  for (let i = haystack.indexOf(needle); i >= 0; i = haystack.indexOf(needle, i + needle.length)) n++;
  return n;
}

/** Replaces exact text in a file's content. Throws when the text is missing, or found more than once without `all`. */
export function applyEdit(content: string, oldText: string, newText: string, all = false): { content: string; count: number } {
  if (!oldText) throw new Error('old_text is empty.');
  // Windows files often use CRLF while the model writes LF; match the file's line endings.
  if (content.includes('\r\n') && !oldText.includes('\r\n') && countOf(content, oldText) === 0) {
    const crlf = (s: string) => s.replace(/\r?\n/g, '\r\n');
    if (countOf(content, crlf(oldText)) > 0) return applyEdit(content, crlf(oldText), crlf(newText), all);
  }
  const count = countOf(content, oldText);
  if (count === 0) throw new Error('old_text was not found in the file. Read the file again and copy the exact text, including spaces.');
  if (count > 1 && !all) throw new Error(`old_text was found ${count} times. Add surrounding lines to make it unique, or set replace_all.`);
  return { content: all ? content.split(oldText).join(newText) : content.replace(oldText, () => newText), count: all ? count : 1 };
}

function globToRegex(glob: string): RegExp {
  const body = glob
    .split('')
    .map((c) => (c === '*' ? '[^\\\\/]*' : c === '?' ? '.' : /[.+^${}()|[\]\\]/.test(c) ? `\\${c}` : c))
    .join('');
  return new RegExp(`^${body}$`, 'i');
}

/** Regex search through text files under a folder, skipping dependency and build folders. */
export async function searchFiles(root: string, pattern: string, glob?: string, signal?: AbortSignal): Promise<string[]> {
  let re: RegExp;
  try {
    re = new RegExp(pattern, 'i');
  } catch {
    re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  }
  const nameRe = glob ? globToRegex(glob) : null;
  const hits: string[] = [];
  let files = 0;
  const walk = async (dir: string): Promise<void> => {
    if (hits.length >= MAX_MATCHES || files >= MAX_FILES || signal?.aborted) return;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (hits.length >= MAX_MATCHES || files >= MAX_FILES) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) await walk(full);
        continue;
      }
      if (!e.isFile() || (nameRe && !nameRe.test(e.name))) continue;
      files++;
      const stat = await fs.stat(full).catch(() => null);
      if (!stat || stat.size > MAX_SEARCH_BYTES) continue;
      const text = await fs.readFile(full, 'utf8').catch(() => '');
      if (text.includes('\u0000')) continue;
      const lines = text.split(/\r?\n/);
      for (let n = 0; n < lines.length && hits.length < MAX_MATCHES; n++) {
        const line = lines[n] ?? '';
        if (re.test(line)) hits.push(`${path.relative(root, full) || e.name}:${n + 1}: ${line.trim().slice(0, 240)}`);
      }
    }
  };
  const stat = await fs.stat(root);
  if (stat.isFile()) {
    const text = await fs.readFile(root, 'utf8');
    text.split(/\r?\n/).forEach((line, n) => {
      if (hits.length < MAX_MATCHES && re.test(line)) hits.push(`${n + 1}: ${line.trim().slice(0, 240)}`);
    });
  } else await walk(root);
  return hits;
}

const SEARCH_TIMEOUT_MS = 30_000;

/** Runs searchFiles in a worker thread: a slow regex or a huge folder can be stopped. */
function searchInWorker(root: string, pattern: string, glob: string | undefined, signal: AbortSignal): Promise<string[]> {
  if (pattern.length > 500) return Promise.reject(new Error('The pattern is too long (over 500 characters).'));
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { root, pattern, glob, maxMatches: MAX_MATCHES, maxFiles: MAX_FILES, maxBytes: MAX_SEARCH_BYTES, skip: [...SKIP_DIRS] } });
    const stop = (e: Error) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      void worker.terminate();
      reject(e);
    };
    const timer = setTimeout(() => stop(new Error(`The search took longer than ${SEARCH_TIMEOUT_MS / 1000} s; narrow the folder or the pattern.`)), SEARCH_TIMEOUT_MS);
    const onAbort = () => stop(new Error('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    worker.once('message', (hits: string[]) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      void worker.terminate();
      resolve(hits);
    });
    worker.once('error', (e) => stop(e instanceof Error ? e : new Error(String(e))));
  });
}

/** The worker body: the same walk as searchFiles, in plain JavaScript (String.raw keeps its backslashes as written). */
const WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
const { root, pattern, glob, maxMatches, maxFiles, maxBytes, skip } = workerData;
const escapeRe = (s) => s.replace(/[.*+?^$|()[\]{}\\]/g, '\\$&');
let re;
try { re = new RegExp(pattern, 'i'); } catch { re = new RegExp(escapeRe(pattern), 'i'); }
const nameRe = glob ? new RegExp('^' + glob.split('').map((c) => (c === '*' ? '[^\\\\/]*' : c === '?' ? '.' : escapeRe(c))).join('') + '$', 'i') : null;
const skipSet = new Set(skip);
const hits = [];
let files = 0;
function scan(file, label) {
  let st;
  try { st = fs.statSync(file); } catch { return; }
  if (st.size > maxBytes) return;
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  if (text.includes('\u0000')) return;
  const lines = text.split(/\r?\n/);
  for (let n = 0; n < lines.length && hits.length < maxMatches; n++) {
    if (re.test(lines[n])) hits.push((label ? label + ':' : '') + (n + 1) + ': ' + lines[n].trim().slice(0, 240));
  }
}
function walk(dir) {
  if (hits.length >= maxMatches || files >= maxFiles) return;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (hits.length >= maxMatches || files >= maxFiles) return;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (!skipSet.has(e.name)) walk(full); continue; }
    if (!e.isFile() || (nameRe && !nameRe.test(e.name))) continue;
    files++;
    scan(full, path.relative(root, full) || e.name);
  }
}
let st;
try { st = fs.statSync(root); } catch { throw new Error('Not found: ' + root); }
if (st.isFile()) scan(root, ''); else walk(root);
parentPort.postMessage(hits);
`;

export function filesTools(defaultRoot: string, ask: () => boolean): Tool[] {
  const rootOf = (workdir?: string) => workdir ?? defaultRoot;
  const where = "Paths can be absolute (anywhere on the PC; forward slashes work, e.g. C:/Users/...) or relative to the chat's working folder (the project folder, or the home folder).";
  return [
    {
      name: 'files_list',
      title: 'List files',
      description: `List files and folders. ${where}`,
      inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Folder. Empty for the working folder.' } }, additionalProperties: false },
      summarize: (i) => `Listed ${String(i.path || 'the working folder')}`,
      run: async (i, ctx) => {
        const dir = resolvePath(rootOf(ctx.workdir), String(i.path ?? ''));
        const entries = await fs.readdir(dir, { withFileTypes: true });
        const lines = entries.map((e) => `${e.isDirectory() ? '[dir] ' : ''}${e.name}`);
        return { text: lines.length ? `${dir}\n${lines.join('\n')}` : `${dir}\n(empty folder)` };
      },
    },
    {
      name: 'files_read',
      title: 'Read a file',
      description: `Read a text file. ${where}`,
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
      summarize: (i) => `Read ${String(i.path)}`,
      run: async (i, ctx) => {
        const file = resolvePath(rootOf(ctx.workdir), String(i.path));
        const { text, truncated, binary } = await readTextFile(file, MAX_READ);
        if (binary) return { text: `${file} looks like a binary file; read it with a tool made for that format (shell_run).`, isError: true };
        return { text: `${maskForModel(text)}${truncated ? '\n[... truncated]' : ''}` };
      },
    },
    {
      name: 'files_search',
      title: 'Search files',
      description: `Find lines matching a regular expression (case-insensitive) in text files under a folder, or in one file. Skips node_modules, .git and build folders. ${where}`,
      inputSchema: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'Regular expression, e.g. "function\\s+send".' },
          path: { type: 'string', description: 'Folder or file to search. Empty for the working folder.' },
          glob: { type: 'string', description: 'Only file names like this, e.g. "*.ts".' },
        },
        required: ['pattern'],
        additionalProperties: false,
      },
      summarize: (i) => `Searched for "${String(i.pattern)}"${i.glob ? ` in ${String(i.glob)}` : ''}`,
      run: async (i, ctx) => {
        const root = resolvePath(rootOf(ctx.workdir), String(i.path ?? ''));
        const hits = await searchInWorker(root, String(i.pattern), i.glob ? String(i.glob) : undefined, ctx.signal);
        return { text: hits.length ? maskForModel(`${hits.join('\n')}${hits.length >= MAX_MATCHES ? '\n[... more matches not shown]' : ''}`) : 'No matches.' };
      },
    },
    {
      name: 'files_write',
      title: 'Write a file',
      description: `Create or overwrite a text file. Folders are created as needed. ${where}`,
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content'],
        additionalProperties: false,
      },
      group: 'files',
      needsApproval: () => ask(),
      summarize: (i) => `Write ${String(i.path)} (${String(i.content ?? '').length} chars)`,
      run: async (i, ctx) => {
        const file = resolvePath(rootOf(ctx.workdir), String(i.path));
        if (String(i.content).includes(MASK_MARK)) return { text: MASKED_WRITE, isError: true };
        const before = ctx.chatId ? await readForChanges(file) : undefined;
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, String(i.content), 'utf8');
        if (ctx.chatId) remember(ctx.chatId, file, before, String(i.content));
        return { text: `Saved ${file}` };
      },
    },
    {
      name: 'files_edit',
      title: 'Edit a file',
      description: `Replace exact text in an existing file; the rest of the file stays as it is. Read the file first and copy old_text exactly. ${where}`,
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          old_text: { type: 'string', description: 'Exact text to replace; must appear once unless replace_all is set.' },
          new_text: { type: 'string', description: 'Replacement text.' },
          replace_all: { type: 'boolean', description: 'Replace every occurrence.' },
        },
        required: ['path', 'old_text', 'new_text'],
        additionalProperties: false,
      },
      group: 'files',
      needsApproval: () => ask(),
      summarize: (i) => `Edit ${String(i.path)}`,
      run: async (i, ctx) => {
        const file = resolvePath(rootOf(ctx.workdir), String(i.path));
        if (String(i.old_text).includes(MASK_MARK) || String(i.new_text).includes(MASK_MARK)) return { text: MASKED_WRITE, isError: true };
        const bytes = await fs.readFile(file);
        const raw = bytes.toString('utf8');
        const r = applyEdit(raw.replace(/^\uFEFF/, ''), String(i.old_text), String(i.new_text), i.replace_all === true);
        await fs.writeFile(file, r.content, 'utf8');
        if (ctx.chatId) remember(ctx.chatId, file, snapshotOf(bytes), r.content);
        return { text: `Edited ${file} (${r.count} change${r.count === 1 ? '' : 's'}).` };
      },
    },
  ];
}
