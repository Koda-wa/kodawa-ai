import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { app, nativeImage } from 'electron';
import type { FilePart, FileUpload } from '@shared/ipc-types';
import { fileKind, formatBytes, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, MAX_FILES, MAX_PASTED_FILE_BYTES } from '@shared/attachments';
import { saveImage } from './store/images';
import { imageFormat } from './tools/images';
import type { ToolImage } from './tools/types';

/** Vision models see about this many pixels on the long side; larger pictures only cost upload time and tokens. */
const LONG_SIDE = 1568;
/** Bedrock takes images up to 3.75 MB; this leaves room. */
export const SEND_LIMIT = 3_500_000;

/** A picture made small enough to send. PNG stays PNG when it fits; GIF and WebP cannot be re-encoded here. */
export function fitAttachment(img: ToolImage): ToolImage {
  if (img.format === 'gif' || img.format === 'webp') return img;
  const n = nativeImage.createFromBuffer(Buffer.from(img.bytes));
  const { width, height } = n.getSize();
  if (!width || !height) return img;
  const big = Math.max(width, height) > LONG_SIDE;
  if (!big && img.bytes.length <= SEND_LIMIT) return img;
  const scaled = big ? (width >= height ? n.resize({ width: LONG_SIDE, quality: 'best' }) : n.resize({ height: LONG_SIDE, quality: 'best' })) : n;
  if (img.format === 'png') {
    const png = new Uint8Array(scaled.toPNG());
    if (png.length <= SEND_LIMIT) return { format: 'png', bytes: png };
  }
  return { format: 'jpeg', bytes: new Uint8Array(scaled.toJPEG(85)) };
}

/** Checks every attached picture first, then saves them; returns their kodawa-img:// addresses in order. */
export function saveAttachments(list: Uint8Array[]): string[] {
  if (list.length > MAX_ATTACHMENTS) throw new Error(`At most ${MAX_ATTACHMENTS} images go with one message.`);
  const ready = list.map((raw, i) => {
    const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBufferLike);
    const which = list.length === 1 ? 'The image' : `Image ${i + 1}`;
    if (bytes.length > MAX_ATTACHMENT_BYTES) throw new Error(`${which} is larger than 20 MB.`);
    const format = imageFormat(bytes);
    if (!format) throw new Error(`${which} is not a PNG, JPEG, GIF or WebP picture.`);
    const fitted = fitAttachment({ format, bytes });
    if (fitted.bytes.length > SEND_LIMIT) throw new Error(`${which} is too large to send. GIF and WebP pictures must be under 3.5 MB.`);
    return fitted;
  });
  return ready.map((img) => saveImage(img.bytes, img.format).url);
}

/** Where files pasted from the clipboard (which have no place on disk) are kept: Documents\Kodawa AI\Attachments. */
function pastedFolder(): string {
  const day = new Date().toISOString().slice(0, 10);
  return path.join(app.getPath('documents'), 'Kodawa AI', 'Attachments', day);
}

/** A file name Windows accepts, kept readable: no control characters, none of <>:"/\\|?*, no leading dots. */
function safeName(name: string): string {
  const printable = Array.from(name)
    .filter((ch) => ch.charCodeAt(0) >= 32)
    .join('');
  const clean = printable.replace(/[<>:"/\\|?*]/g, '_').replace(/^\.+/, '').trim().slice(0, 120);
  return clean || 'file';
}

/**
 * Files that go with a message. A file with a place on disk stays there (a big video is never copied); a pasted file
 * is saved first. Every file is checked before any is saved.
 */
export function saveFileAttachments(list: FileUpload[], folder = pastedFolder()): FilePart[] {
  if (list.length > MAX_FILES) throw new Error(`At most ${MAX_FILES} files go with one message.`);
  const ready = list.map((f, i) => {
    const which = `"${f.name || `File ${i + 1}`}"`;
    if (f.path) {
      const full = path.resolve(f.path);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(full);
      } catch {
        throw new Error(`${which} is not on this PC any more.`);
      }
      if (!stat.isFile()) throw new Error(`${which} is a folder. Attach the files inside it, or name the folder in your message.`);
      return { kind: 'path' as const, part: { type: 'file' as const, path: full, name: path.basename(full), size: stat.size, mime: f.mime || '' } };
    }
    const bytes = f.bytes instanceof Uint8Array ? f.bytes : f.bytes ? new Uint8Array(f.bytes as ArrayBufferLike) : null;
    if (!bytes) throw new Error(`${which} could not be read.`);
    if (bytes.length > MAX_PASTED_FILE_BYTES) throw new Error(`${which} is larger than ${formatBytes(MAX_PASTED_FILE_BYTES)}. Drop it from a folder instead of pasting it.`);
    return { kind: 'bytes' as const, bytes, name: safeName(f.name || 'pasted file'), mime: f.mime || '' };
  });
  return ready.map((r) => {
    if (r.kind === 'path') return r.part;
    fs.mkdirSync(folder, { recursive: true });
    const full = path.join(folder, `${randomUUID().slice(0, 8)}-${r.name}`);
    fs.writeFileSync(full, r.bytes);
    return { type: 'file' as const, path: full, name: r.name, size: r.bytes.length, mime: r.mime };
  });
}

/** What the model reads about a message's files: where they are and how to work with them. */
export function filesNote(files: FilePart[]): string {
  if (!files.length) return '';
  const lines = files.map((f) => `- ${f.name} (${fileKind(f.name, f.mime)}, ${formatBytes(f.size)}): ${f.path}`);
  return (
    `[The user attached ${files.length === 1 ? 'a file' : `${files.length} files`}. ${files.length === 1 ? 'It is' : 'They are'} on this PC; work with ` +
    `${files.length === 1 ? 'it' : 'them'} through your tools: media_frames to look inside a video, ffmpeg in shell_run to cut, convert or measure ` +
    'media, the FilmCraft and SoundCraft apps for editing, files_read for text files. Leave the user\'s own files unchanged unless they ask.]\n' +
    lines.join('\n')
  );
}
