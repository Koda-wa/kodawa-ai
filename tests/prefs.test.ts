import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '' } }));

import { addMessage, createChat, forkChat, listChats, openDb, readPrefs, setChatPrefs } from '../src/main/store/db';

describe('settings kept per chat', () => {
  it('saves each chat\'s own model and settings, and a fork starts with its parent\'s', () => {
    openDb(':memory:');
    const a = createChat('A', 'global.openai.gpt-6.3-astra');
    const b = createChat('B', 'global.openai.gpt-6.3-astra');
    expect(listChats().every((c) => c.prefs === null)).toBe(true);
    setChatPrefs(a, 'global.anthropic.claude-sonnet-5-5', { effort: 'max', mode: 'ask', toolsets: { desktop: true, zen: false, ultracode: true } });
    setChatPrefs(b, 'global.openai.gpt-6.3-astra', { effort: 'low' });
    const byId = Object.fromEntries(listChats().map((c) => [c.id, c]));
    expect(byId[a]).toMatchObject({ modelId: 'global.anthropic.claude-sonnet-5-5', prefs: { effort: 'max', mode: 'ask', toolsets: { desktop: true, zen: false, ultracode: true } } });
    expect(byId[b]).toMatchObject({ modelId: 'global.openai.gpt-6.3-astra', prefs: { effort: 'low' } });

    const first = addMessage({ chatId: a, role: 'user', content: 'hi', modelId: null });
    const fork = forkChat(a, first.id);
    expect(listChats().find((c) => c.id === fork)?.prefs).toEqual(byId[a]!.prefs);
  });

  it('keeps only values the app still knows', () => {
    expect(readPrefs('{"effort":"turbo","mode":"full","toolsets":{"zen":"yes","desktop":true}}')).toEqual({
      mode: 'full',
      toolsets: { desktop: true, zen: false, ultracode: false },
    });
    expect(readPrefs('not json')).toBeNull();
    expect(readPrefs(null)).toBeNull();
  });
});
