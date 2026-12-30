import type { ContentBlock, Message } from '@aws-sdk/client-bedrock-runtime';
import type { ChatTurn } from './types';

/** Stands in for the words of a message that carries only pictures. */
export const ONLY_IMAGES = '(The user sent the image above without a message.)';

/** Bedrock wants alternating user/assistant turns that start with a user turn; merge any repeats. */
export function toBedrockMessages(turns: ChatTurn[]): Message[] {
  const out: Message[] = [];
  for (const t of turns) {
    const images = t.role === 'user' ? (t.images ?? []) : [];
    const hasText = !!t.text.trim();
    if (!hasText && !images.length) continue;
    // Pictures go before the words that ask about them.
    const content: ContentBlock[] = [
      ...images.map((img): ContentBlock => ({ image: { format: img.format, source: { bytes: img.bytes } } })),
      { text: hasText ? t.text : ONLY_IMAGES },
    ];
    const last = out[out.length - 1];
    if (last && last.role === t.role) {
      last.content = [...(last.content ?? []), ...content];
    } else {
      out.push({ role: t.role, content });
    }
  }
  while (out[0] && out[0].role !== 'user') out.shift();
  return out;
}
