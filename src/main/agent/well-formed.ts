import type { ContentBlock, Message, SystemContentBlock, ToolResultContentBlock } from '@aws-sdk/client-bedrock-runtime';

/** Half of a UTF-16 pair with no other half, as left by cutting text in the middle of an emoji. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** The text with every broken character replaced by U+FFFD; Bedrock refuses requests that contain them. */
export function wellFormed(s: string): string {
  LONE_SURROGATE.lastIndex = 0;
  return LONE_SURROGATE.test(s) ? s.replace(LONE_SURROGATE, '\uFFFD') : s;
}

function fixValue(v: unknown): unknown {
  if (typeof v === 'string') return wellFormed(v);
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) v[i] = fixValue(v[i]);
    return v;
  }
  if (v && typeof v === 'object' && !ArrayBuffer.isView(v)) {
    const o = v as Record<string, unknown>;
    for (const k of Object.keys(o)) o[k] = fixValue(o[k]);
  }
  return v;
}

function fixResult(c: ToolResultContentBlock): void {
  if (c.text !== undefined) c.text = wellFormed(c.text);
  if (c.json !== undefined) c.json = fixValue(c.json) as never;
}

function fixBlock(b: ContentBlock): void {
  if (b.text !== undefined) b.text = wellFormed(b.text);
  if (b.toolUse?.input !== undefined) b.toolUse.input = fixValue(b.toolUse.input) as never;
  for (const c of b.toolResult?.content ?? []) fixResult(c);
  // Thinking blocks are left as they came: their text is bound to a signature.
}

/** Repairs broken characters in place, in everything the request sends except thinking blocks. */
export function repairMessages(messages: Message[], system?: SystemContentBlock[]): void {
  for (const m of messages) for (const b of m.content ?? []) fixBlock(b);
  for (const s of system ?? []) if (s.text !== undefined) s.text = wellFormed(s.text);
}
