import type { MessagePart } from '@shared/ipc-types';

export type Mood =
  | 'idle'
  | 'sleep'
  | 'think'
  | 'write'
  | 'code'
  | 'browse'
  | 'desktop'
  | 'ask'
  | 'listen'
  | 'speak'
  | 'happy'
  | 'oops'
  | 'poke'
  | 'dizzy'
  | 'wave';

/** Short-lived reactions; they win over everything else while they last. */
export type Reaction = 'poke' | 'dizzy' | 'wave';
export type Flash = { mood: 'happy' | 'oops'; at: number };

export const FLASH_MS = 2600;
export const SLEEP_AFTER_MS = 120_000;

export interface MoodInput {
  streaming: MessagePart[] | null;
  listening: boolean;
  speaking: boolean;
  flash: Flash | null;
  reaction: Reaction | null;
  idleMs: number;
  now: number;
}

/** The mood for a tool, from its registered name (browser_*, files_*, desktop_*, zen_*). */
export function toolMood(name: string): Mood {
  if (name.startsWith('browser_')) return 'browse';
  if (name.startsWith('desktop_') || name.startsWith('zen_')) return 'desktop';
  return 'code';
}

export function pickMood(s: MoodInput): Mood {
  if (s.reaction) return s.reaction;
  if (s.streaming) {
    const tools = s.streaming.filter((p) => p.type === 'tool');
    if (tools.some((p) => p.status === 'waiting')) return 'ask';
    const running = tools.find((p) => p.status === 'running');
    if (running) return toolMood(running.name);
    const last = s.streaming[s.streaming.length - 1];
    return last?.type === 'text' && last.text.trim() ? 'write' : 'think';
  }
  if (s.listening) return 'listen';
  if (s.speaking) return 'speak';
  if (s.flash && s.now - s.flash.at < FLASH_MS) return s.flash.mood;
  if (s.idleMs >= SLEEP_AFTER_MS) return 'sleep';
  return 'idle';
}

/** True while Koda is helping with a task and should stay near the composer. */
export function isBusy(mood: Mood): boolean {
  return ['think', 'write', 'code', 'browse', 'desktop', 'ask', 'listen', 'speak'].includes(mood);
}

export const LINES: Partial<Record<Mood, string>> = {
  think: 'Thinking…',
  write: 'Writing the answer',
  code: 'Working on files',
  browse: 'Looking around the web',
  desktop: 'Using your PC',
  ask: 'Your turn',
  listen: 'Listening…',
  happy: 'Done!',
  oops: 'Something broke',
  dizzy: 'Whoa, dizzy',
  wave: 'Hi, I am Koda',
};

export const POKE_LINES = ['Hey!', 'That tickles', 'Boop', 'Ready when you are', 'Ask me anything', 'Still here'];
