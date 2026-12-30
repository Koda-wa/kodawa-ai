import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { net, protocol } from 'electron';
import type { ImageFormat, ToolImage } from '../tools/types';

/** Images (screenshots, generated pictures) live on disk; the chat shows them as kodawa-img://<file>. */
export const IMAGE_SCHEME = 'kodawa-img';
const NAME_RE = /^[0-9a-f-]{36}\.(png|jpeg|jpg|gif|webp)$/;
let dir = '';

export function registerImageScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: IMAGE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
}

export function initImageStore(folder: string): void {
  dir = folder;
  fs.mkdirSync(dir, { recursive: true });
  protocol.handle(IMAGE_SCHEME, (request) => {
    const name = decodeURIComponent(new URL(request.url).hostname + new URL(request.url).pathname).replace(/\/+$/, '').replace(/^\/+/, '');
    if (!NAME_RE.test(name)) return new Response('not found', { status: 404 });
    return net.fetch(pathToFileURL(path.join(dir, name)).toString());
  });
}

/** The bytes behind a kodawa-img:// address, or null when it is not one of ours or the file is gone. */
export function loadImage(src: string): ToolImage | null {
  const prefix = `${IMAGE_SCHEME}://`;
  const name = src.startsWith(prefix) ? src.slice(prefix.length).replace(/\/+$/, '') : '';
  if (!NAME_RE.test(name)) return null;
  try {
    const bytes = new Uint8Array(fs.readFileSync(path.join(dir, name)));
    const ext = name.slice(name.lastIndexOf('.') + 1);
    return { format: (ext === 'jpg' ? 'jpeg' : ext) as ImageFormat, bytes };
  } catch {
    return null;
  }
}

export function saveImage(bytes: Uint8Array, format: ImageFormat): { url: string; file: string } {
  const name = `${randomUUID()}.${format}`;
  const file = path.join(dir, name);
  fs.writeFileSync(file, bytes);
  return { url: `${IMAGE_SCHEME}://${name}`, file };
}
