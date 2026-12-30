import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '' } }));

import { claim, holderOf, LEASE_MS, releaseAll } from '../src/main/mcp/lease';
import { browserTools, pageKey } from '../src/main/tools/browser-tools';
import type { AiBrowser } from '../src/main/browser/ai-browser';

describe('one chat at a time on the user\'s Zen and desktop', () => {
  it('lets the holder renew, keeps others out until it is done or quiet, then lets them in', () => {
    const t = 1_000_000;
    expect(claim('zen', 'chat-a', t)).toBeNull();
    expect(claim('zen', 'chat-a', t + 1000)).toBeNull();
    expect(claim('zen', 'chat-b', t + 2000)).toBe('chat-a');
    // Another resource is free for anyone.
    expect(claim('desktop', 'chat-b', t + 2000)).toBeNull();
    // Quiet for longer than the lease: the next chat takes over.
    expect(claim('zen', 'chat-b', t + 1000 + LEASE_MS + 1)).toBeNull();
    expect(holderOf('zen', t + 1000 + LEASE_MS + 2)).toBe('chat-b');
    // An answer that ends lets go at once.
    releaseAll('chat-b');
    expect(holderOf('zen')).toBeNull();
    expect(holderOf('desktop')).toBeNull();
    expect(claim('zen', 'chat-a')).toBeNull();
    releaseAll('chat-a');
  });
});

describe('the AI browser in chats that run at the same time', () => {
  /** A stand-in for the app's browser: one fake page per key, each reporting its own address. */
  function fakeBrowser() {
    const pages = new Map<string, { url: string }>();
    const wc = (key: string) => {
      const p = pages.get(key)!;
      return {
        getURL: () => p.url,
        isLoading: () => false,
        stop: () => {},
        executeJavaScriptInIsolatedWorld: async () => ({ url: p.url, title: `Title of ${p.url}`, elements: [], text: '', scrollY: 0, height: 0, viewport: 0 }),
      };
    };
    const browser = {
      page: (key: string) => {
        if (!pages.has(key)) pages.set(key, { url: '' });
        return wc(key);
      },
      existing: (key: string) => (pages.has(key) ? wc(key) : null),
      open: async (key: string, url: string) => {
        if (!pages.has(key)) pages.set(key, { url: '' });
        pages.get(key)!.url = url;
      },
      reveal: () => {},
      isShown: () => false,
      waitForBounds: async () => true,
    };
    return { browser: browser as unknown as AiBrowser, pages };
  }

  it('keeps each chat and each helper on a page of its own', async () => {
    const { browser, pages } = fakeBrowser();
    const tools = browserTools(browser);
    const open = tools.find((t) => t.name === 'browser_open')!;
    const read = tools.find((t) => t.name === 'browser_snapshot')!;
    const signal = new AbortController().signal;
    const a = { signal, chatId: 'chat-a' };
    const b = { signal, chatId: 'chat-b' };
    const helper = { signal, chatId: 'chat-a', agentId: 'helper-1' };
    expect(pageKey(helper)).toBe('helper-1');

    // Both chats open a page at the same moment; each reads back its own.
    await Promise.all([open.run({ url: 'https://example.com' }, a), open.run({ url: 'https://www.iana.org' }, b)]);
    await open.run({ url: 'https://kodawa.dev' }, helper);
    expect((await read.run({}, a)).text).toContain('URL: https://example.com');
    expect((await read.run({}, b)).text).toContain('URL: https://www.iana.org');
    expect((await read.run({}, helper)).text).toContain('URL: https://kodawa.dev');
    expect([...pages.keys()].sort()).toEqual(['chat-a', 'chat-b', 'helper-1']);

    // A chat that has not opened anything is told so, instead of reading someone else's page.
    const none = await read.run({}, { signal, chatId: 'chat-c' });
    expect(none.isError).toBe(true);
    expect(none.text).toContain('No page is open in your browser yet');
  });
});
