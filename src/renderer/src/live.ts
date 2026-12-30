import type { ChatEvent, MessagePart } from '@shared/ipc-types';

/** Events that build an answer while it streams (the rest end it). */
export function isLiveEvent(e: ChatEvent): boolean {
  return e.type === 'start' || e.type === 'delta' || e.type === 'tool' || e.type === 'approval' || e.type === 'turn';
}

/** The answer's parts after one streaming event. */
export function applyLive(parts: MessagePart[], e: ChatEvent): MessagePart[] {
  // What it said so far was saved with the user's new message; the answer goes on from an empty part.
  if (e.type === 'turn') return [];
  if (e.type === 'delta') {
    const last = parts[parts.length - 1];
    if (last?.type === 'text') return [...parts.slice(0, -1), { type: 'text', text: last.text + e.text }];
    return [...parts, { type: 'text', text: e.text }];
  }
  if (e.type === 'tool' || e.type === 'approval') {
    const i = parts.findIndex((p) => p.type === 'tool' && p.toolUseId === e.part.toolUseId);
    return i >= 0 ? parts.map((p, j) => (j === i ? e.part : p)) : [...parts, e.part];
  }
  return parts;
}

/** The visible text of a message: its text parts, without tool cards. */
export function messageText(content: string, parts: MessagePart[] | null): string {
  if (!parts) return content;
  return parts
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('')
    .trim();
}
