import type { ImageBlock, Message } from '@aws-sdk/client-bedrock-runtime';

/** Longest side a picture keeps; Claude takes at most 2000 pixels a side once a request has many pictures. */
export const IMAGE_LONG_SIDE = 1568;
/** Smaller still, after Bedrock refused a picture's size anyway. */
export const IMAGE_SMALL_SIDE = 1000;

export type Resize = (bytes: Uint8Array, longSide: number) => { format: 'jpeg'; bytes: Uint8Array } | null;

let loaded: Resize | null | undefined;

/** Electron's image scaler, or null where it is not available (unit tests). */
export async function loadResizer(): Promise<Resize | null> {
  if (loaded !== undefined) return loaded;
  try {
    const { nativeImage } = await import('electron');
    if (!nativeImage?.createFromBuffer) return (loaded = null);
    loaded = (bytes, longSide) => {
      const n = nativeImage.createFromBuffer(Buffer.from(bytes));
      const { width, height } = n.getSize();
      if (!width || Math.max(width, height) <= longSide) return null;
      const scaled = width >= height ? n.resize({ width: longSide, quality: 'best' }) : n.resize({ height: longSide, quality: 'best' });
      return { format: 'jpeg', bytes: new Uint8Array(scaled.toJPEG(85)) };
    };
  } catch {
    loaded = null;
  }
  return loaded;
}

/** Picture bytes already known to fit, with the side they were checked against. */
const checked = new WeakMap<Uint8Array, number>();

function fit(img: ImageBlock, resize: Resize, longSide: number): boolean {
  const bytes = img.source?.bytes;
  if (!bytes) return false;
  const known = checked.get(bytes);
  if (known !== undefined && known <= longSide) return false;
  let out: ReturnType<Resize>;
  try {
    out = resize(bytes, longSide);
  } catch {
    out = null;
  }
  if (!out) {
    checked.set(bytes, longSide);
    return false;
  }
  img.format = out.format;
  img.source = { bytes: out.bytes };
  checked.set(out.bytes, longSide);
  return true;
}

/** Scales down, in place, every picture in the conversation that is larger than `longSide`. Returns how many changed. */
export function fitImages(messages: Message[], resize: Resize, longSide = IMAGE_LONG_SIDE): number {
  let changed = 0;
  for (const m of messages) {
    for (const b of m.content ?? []) {
      if (b.image && fit(b.image, resize, longSide)) changed++;
      for (const c of b.toolResult?.content ?? []) if (c.image && fit(c.image, resize, longSide)) changed++;
    }
  }
  return changed;
}

/** Bedrock's refusal of a picture that is too large. */
export const IMAGE_TOO_LARGE = /image dimensions exceed|exceed max allowed size for many-image|image (?:is )?too large|image exceeds/i;
