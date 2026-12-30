import { beforeEach, describe, expect, it, vi } from 'vitest';

const views: Array<{ setBounds: ReturnType<typeof vi.fn>; setVisible: ReturnType<typeof vi.fn>; webContents: { url: string; close: ReturnType<typeof vi.fn> } }> = [];
vi.mock('electron', () => ({
  app: { getPath: () => '' },
  session: { fromPartition: () => ({ setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), setDevicePermissionHandler: vi.fn(), on: vi.fn() }) },
  WebContentsView: class {
    setBounds = vi.fn();
    setVisible = vi.fn();
    setBackgroundColor = vi.fn();
    webContents = {
      url: '',
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
      getURL() {
        return this.url;
      },
      getTitle() {
        return this.url ? `Title of ${this.url}` : '';
      },
      isLoading: () => false,
      isDestroyed: () => false,
      close: vi.fn(),
      loadURL(u: string) {
        this.url = u;
        return Promise.resolve();
      },
      navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    };
    constructor() {
      views.push(this);
    }
  },
}));

import { AiBrowser, MAX_TABS } from '../src/main/browser/ai-browser';
import { tabList } from '../src/main/tools/browser-tools';

function makeBrowser() {
  const children: unknown[] = [];
  const win = {
    contentView: {
      children,
      addChildView: (v: unknown) => {
        const i = children.indexOf(v);
        if (i >= 0) children.splice(i, 1);
        children.push(v);
      },
      removeChildView: (v: unknown) => children.splice(children.indexOf(v), 1),
    },
    webContents: { getZoomFactor: () => 1 },
    on: vi.fn(),
  };
  const states: Array<{ tabs: Array<{ active: boolean; url: string }> }> = [];
  const browser = new AiBrowser(win as never, (s) => states.push(s));
  browser.setVisible(true);
  browser.setBounds({ x: 900, y: 80, width: 600, height: 700 });
  browser.focus('chat');
  return { browser, states };
}

describe('browser tabs', () => {
  beforeEach(() => {
    views.length = 0;
  });

  it('opens a new tab in front and keeps the first one loaded behind it', async () => {
    const { browser, states } = makeBrowser();
    await browser.open('chat', 'example.com');
    await browser.newTab('chat', 'kodawa.dev');
    expect(browser.tabs('chat').map((t) => [t.url, t.active])).toEqual([
      ['https://example.com', false],
      ['https://kodawa.dev', true],
    ]);
    expect(views[0]!.setVisible).toHaveBeenLastCalledWith(false);
    expect(views[1]!.setVisible).toHaveBeenLastCalledWith(true);
    // The other tools work on the tab in front.
    expect(browser.existing('chat')!.getURL()).toBe('https://kodawa.dev');
    expect(states.at(-1)!.tabs).toHaveLength(2);
  });

  it('switches and closes tabs, and the neighbour comes to the front', async () => {
    const { browser } = makeBrowser();
    await browser.open('chat', 'a.com');
    await browser.newTab('chat', 'b.com');
    await browser.newTab('chat', 'c.com');
    const [a, b, c] = browser.tabs('chat');
    browser.switchTab('chat', a!.id);
    expect(browser.existing('chat')!.getURL()).toBe('https://a.com');
    browser.switchTab('chat', b!.id);
    browser.closeTab('chat', b!.id);
    expect(browser.tabs('chat').map((t) => t.url)).toEqual(['https://a.com', 'https://c.com']);
    expect(browser.existing('chat')!.getURL()).toBe('https://c.com');
    expect(views[1]!.webContents.close).toHaveBeenCalled();
    browser.closeTab('chat', c!.id);
    browser.closeTab('chat', a!.id);
    expect(browser.existing('chat')).toBeNull();
  });

  it('uses an empty first tab instead of opening a second, and keeps a chat to its limit', async () => {
    const { browser } = makeBrowser();
    browser.page('chat');
    await browser.newTab('chat', 'first.com');
    expect(browser.tabs('chat')).toHaveLength(1);
    for (let n = 0; n < MAX_TABS + 2; n++) await browser.newTab('chat', `site${n}.com`);
    const tabs = browser.tabs('chat');
    expect(tabs).toHaveLength(MAX_TABS);
    expect(tabs.at(-1)).toMatchObject({ url: `https://site${MAX_TABS + 1}.com`, active: true });
  });

  it('keeps every chat to its own tabs', async () => {
    const { browser } = makeBrowser();
    await browser.newTab('chat', 'mine.com');
    await browser.newTab('other', 'theirs.com');
    expect(browser.tabs('chat').map((t) => t.url)).toEqual(['https://mine.com']);
    expect(browser.tabs('other').map((t) => t.url)).toEqual(['https://theirs.com']);
  });

  it('lists tabs for the model', () => {
    expect(tabList([])).toMatch(/No tabs/);
    expect(tabList([{ title: 'Kodawa', url: 'https://kodawa.dev', active: true }, { title: '', url: '', active: false }])).toBe(
      'Tabs:\n1. Kodawa - https://kodawa.dev (in front)\n2. Untitled - empty',
    );
  });
});
