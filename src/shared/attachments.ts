/** Pictures one message can carry. */
export const MAX_ATTACHMENTS = 8;
/** Other files (videos, audio, documents) one message can carry. */
export const MAX_FILES = 10;
/** Larger pictures are refused before they are read; the app shrinks what it keeps. */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
/** A file with no place on disk (pasted from the clipboard) is copied in, up to this size. Files with a path are never copied. */
export const MAX_PASTED_FILE_BYTES = 200 * 1024 * 1024;
/** Pictures go to the model as images: the formats every Bedrock vision model reads. Anything else goes as a file. */
export const ATTACHMENT_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

export type FileKind = 'video' | 'audio' | 'pdf' | 'document' | 'sheet' | 'archive' | 'code' | 'image' | 'file';

const BY_EXT: Record<string, FileKind> = {
  mp4: 'video', mov: 'video', mkv: 'video', webm: 'video', avi: 'video', wmv: 'video', m4v: 'video', flv: 'video', mpg: 'video', mpeg: 'video', '3gp': 'video',
  mp3: 'audio', wav: 'audio', flac: 'audio', ogg: 'audio', m4a: 'audio', aac: 'audio', opus: 'audio', aif: 'audio', aiff: 'audio', wma: 'audio',
  pdf: 'pdf',
  doc: 'document', docx: 'document', txt: 'document', md: 'document', rtf: 'document', odt: 'document', ppt: 'document', pptx: 'document',
  xls: 'sheet', xlsx: 'sheet', csv: 'sheet', tsv: 'sheet', ods: 'sheet',
  zip: 'archive', rar: 'archive', '7z': 'archive', tar: 'archive', gz: 'archive',
  js: 'code', ts: 'code', tsx: 'code', jsx: 'code', py: 'code', rs: 'code', go: 'code', java: 'code', c: 'code', cpp: 'code', h: 'code', cs: 'code',
  json: 'code', html: 'code', css: 'code', ahk: 'code', ps1: 'code', sh: 'code', sql: 'code', yml: 'code', yaml: 'code', toml: 'code', xml: 'code',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', bmp: 'image', svg: 'image', tif: 'image', tiff: 'image', heic: 'image',
};

/** What kind of file it is, by its type or its name. */
export function fileKind(name: string, mime = ''): FileKind {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (BY_EXT[ext]) return BY_EXT[ext];
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('image/')) return 'image';
  if (mime === 'application/pdf') return 'pdf';
  return 'file';
}

/** "48.2 MB", "312 KB", "18 bytes". */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} byte${n === 1 ? '' : 's'}`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 ? Math.round(v) : Number(v.toFixed(1))} ${units[i]}`;
}
