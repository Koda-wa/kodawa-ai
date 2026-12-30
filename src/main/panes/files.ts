import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { DirEntry, FilePreview } from '@shared/ipc-types';
import { chatProject, listProjects } from '../store/db';
import { readTextFile, resolvePath } from '../tools/files-tools';

const MAX_ENTRIES = 1000;
const PREVIEW_CHARS = 200_000;
const MAX_IMAGE = 8 * 1024 * 1024;
const IMAGES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
};

/** A network path inside a project folder that is itself on that share: the user picked that folder, so its files may be opened. */
function inUncProject(p: string): string | null {
  // eslint-disable-next-line no-control-regex
  if (!/^[\\/]{2}/.test(p) || /[\x00-\x1f]/.test(p)) return null;
  const full = path.resolve(p);
  const under = listProjects().some((proj) => {
    if (!proj.folder || !/^[\\/]{2}/.test(proj.folder)) return false;
    const root = path.resolve(proj.folder).replace(/\\+$/, '').toLowerCase();
    return `${full.toLowerCase()}\\`.startsWith(`${root}\\`);
  });
  return under ? full : null;
}

/** Only absolute local paths (and files inside a project on a network share): the pane never resolves relative or other network paths. */
function local(p: string): string {
  const shared = inUncProject(p);
  if (shared) return shared;
  const full = resolvePath(os.homedir(), p);
  if (!path.isAbsolute(p)) throw new Error('Expected a full path.');
  return full;
}

export function filesRoot(chatId: string | null): string {
  return (chatId && chatProject(chatId)?.folder) || os.homedir();
}

/** Folders first, then files, by name the way Explorer sorts them. */
export async function listDir(dir: string): Promise<DirEntry[]> {
  const full = local(dir);
  const dirents = await fs.readdir(full, { withFileTypes: true });
  const entries = await Promise.all(
    dirents.slice(0, MAX_ENTRIES).map(async (d): Promise<DirEntry | null> => {
      const p = path.join(full, d.name);
      try {
        // Junctions and links are followed to see what they point at.
        const isDir = d.isDirectory() || (d.isSymbolicLink() && (await fs.stat(p)).isDirectory());
        const size = isDir ? null : (await fs.stat(p)).size;
        return { name: d.name, path: p, dir: isDir, size };
      } catch {
        return null;
      }
    }),
  );
  const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  return entries.filter((e): e is DirEntry => !!e).sort((a, b) => Number(b.dir) - Number(a.dir) || byName.compare(a.name, b.name));
}

export async function previewFile(file: string): Promise<FilePreview> {
  const full = local(file);
  let size: number;
  try {
    const st = await fs.stat(full);
    if (!st.isFile()) return { path: full, size: 0, kind: 'missing' };
    size = st.size;
  } catch {
    return { path: full, size: 0, kind: 'missing' };
  }
  const mime = IMAGES[path.extname(full).toLowerCase()];
  if (mime) {
    if (size > MAX_IMAGE) return { path: full, size, kind: 'binary' };
    return { path: full, size, kind: 'image', dataUrl: `data:${mime};base64,${(await fs.readFile(full)).toString('base64')}` };
  }
  const r = await readTextFile(full, PREVIEW_CHARS);
  if (r.binary) return { path: full, size, kind: 'binary' };
  return { path: full, size, kind: 'text', text: r.text, truncated: r.truncated };
}

export function checkLocal(p: string): string {
  return local(p);
}

const TEXT_TYPES = new Set([
  '.txt', '.md', '.json', '.jsonc', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.log', '.csv', '.tsv', '.xml', '.html', '.htm', '.css', '.scss',
  '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.py', '.pyw', '.rb', '.pl', '.php', '.go', '.rs', '.java', '.c', '.h', '.cpp', '.hpp', '.cs', '.sh',
  '.bat', '.cmd', '.ps1', '.psm1', '.vbs', '.vbe', '.wsf', '.hta', '.reg', '.sql', '.env', '.gitignore', '.lock',
]);
const TEXT_NAMES = new Set(['readme', 'license', 'licence', 'changelog', 'dockerfile', 'makefile', 'procfile', 'authors', 'contributing', 'notice', 'codeowners']);
const SAFE_TYPES = new Set([
  ...Object.keys(IMAGES).filter((e) => e !== '.svg'),
  '.pdf', '.mp3', '.wav', '.ogg', '.flac', '.m4a', '.mp4', '.webm', '.mkv', '.mov', '.avi',
]);

/** How the Files and Changes panes open a file: text and scripts in an editor, known media in the default app, everything else only revealed. */
export function openMode(file: string): 'edit' | 'open' | 'reveal' {
  const ext = path.extname(file).toLowerCase();
  const base = path.basename(file).toLowerCase();
  if (TEXT_TYPES.has(ext) || TEXT_NAMES.has(base)) return 'edit';
  if (!ext && base.startsWith('.') && base.length > 1) return 'edit';
  if (SAFE_TYPES.has(ext)) return 'open';
  return 'reveal';
}
