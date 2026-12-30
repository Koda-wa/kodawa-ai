/**
 * The user's Zen browser and their real mouse and keyboard are one of each: two chats using them at once would click
 * over each other (Zen even keeps a single selected tab for everyone). So one chat at a time holds each of them. A
 * chat keeps its hold while it keeps using it, and lets go when its answer ends or after a few quiet minutes.
 */
const leases = new Map<string, { chatId: string; used: number }>();
/** How long a chat keeps its hold after its last call. */
export const LEASE_MS = 3 * 60_000;

/** Takes or renews the hold for this chat; returns the chat that holds it instead, if another one does. */
export function claim(resource: string, chatId: string, now = Date.now()): string | null {
  const held = leases.get(resource);
  if (held && held.chatId !== chatId && now - held.used < LEASE_MS) return held.chatId;
  leases.set(resource, { chatId, used: now });
  return null;
}

/** Lets go of everything this chat holds (its answer ended). */
export function releaseAll(chatId: string): void {
  for (const [resource, held] of [...leases]) if (held.chatId === chatId) leases.delete(resource);
}

export function holderOf(resource: string, now = Date.now()): string | null {
  const held = leases.get(resource);
  return held && now - held.used < LEASE_MS ? held.chatId : null;
}
