import type { ImageFormat, ToolImage } from './types';

/**
 * The real format of image bytes, read from their first bytes; the MIME type a tool states is only a fallback. A wrong label makes
 * Bedrock reject the whole request ("Bedrock is unable to process your request"), so formats it cannot read return null.
 */
export function imageFormat(bytes: Uint8Array, mimeType?: string): ImageFormat | null {
  const b = bytes;
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'gif';
  if (b.length >= 12 && String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP') return 'webp';
  if (b.length > 0) return null;
  const m = /^image\/(png|jpe?g|gif|webp)$/i.exec(mimeType ?? '');
  return m ? ((m[1]!.toLowerCase().startsWith('jp') ? 'jpeg' : m[1]!.toLowerCase()) as ImageFormat) : null;
}

/** Images from MCP tool content, in formats Bedrock accepts, and how many others were left out. */
export function mcpImages(content: Array<{ type: string; data?: string; mimeType?: string }>): { images: ToolImage[]; skipped: number } {
  const images: ToolImage[] = [];
  let skipped = 0;
  for (const c of content) {
    if (c.type !== 'image' || !c.data) continue;
    const bytes = Buffer.from(c.data, 'base64');
    const format = imageFormat(bytes, c.mimeType);
    if (format) images.push({ format, bytes });
    else skipped++;
  }
  return { images, skipped };
}
