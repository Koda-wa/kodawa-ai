import { describe, expect, it } from 'vitest';
import type { MessagePart, ToolPart } from '../src/shared/ipc-types';
import { FLASH_MS, isBusy, pickMood, SLEEP_AFTER_MS, toolMood, type MoodInput } from '../src/renderer/src/mascot-mood';

const base: MoodInput = { streaming: null, listening: false, speaking: false, flash: null, reaction: null, idleMs: 0, now: 10_000 };
const tool = (name: string, status: ToolPart['status']): ToolPart => ({ type: 'tool', toolUseId: name, name, title: name, summary: '', status });

describe('pickMood', () => {
  it('is idle with nothing going on, and sleeps after a long pause', () => {
    expect(pickMood(base)).toBe('idle');
    expect(pickMood({ ...base, idleMs: SLEEP_AFTER_MS })).toBe('sleep');
  });

  it('thinks before text arrives, then writes', () => {
    expect(pickMood({ ...base, streaming: [] })).toBe('think');
    const parts: MessagePart[] = [{ type: 'text', text: 'Hello' }];
    expect(pickMood({ ...base, streaming: parts })).toBe('write');
  });

  it('follows the running tool and asks while an approval waits', () => {
    expect(pickMood({ ...base, streaming: [tool('browser_open', 'running')] })).toBe('browse');
    expect(pickMood({ ...base, streaming: [tool('files_write', 'running')] })).toBe('code');
    expect(pickMood({ ...base, streaming: [tool('desktop_Click', 'running')] })).toBe('desktop');
    expect(pickMood({ ...base, streaming: [tool('browser_open', 'done'), tool('desktop_Type', 'waiting')] })).toBe('ask');
    expect(pickMood({ ...base, streaming: [tool('browser_open', 'done')] })).toBe('think');
  });

  it('shows voice, flashes and reactions in priority order', () => {
    expect(pickMood({ ...base, listening: true })).toBe('listen');
    expect(pickMood({ ...base, speaking: true })).toBe('speak');
    expect(pickMood({ ...base, flash: { mood: 'happy', at: base.now - 100 } })).toBe('happy');
    expect(pickMood({ ...base, flash: { mood: 'oops', at: base.now - FLASH_MS } })).toBe('idle');
    expect(pickMood({ ...base, streaming: [], reaction: 'poke' })).toBe('poke');
  });

  it('maps tools and busy moods', () => {
    expect(toolMood('zen_navigate')).toBe('desktop');
    expect(toolMood('memory_add')).toBe('code');
    expect(isBusy('code')).toBe(true);
    expect(isBusy('idle')).toBe(false);
    expect(isBusy('happy')).toBe(false);
  });
});
