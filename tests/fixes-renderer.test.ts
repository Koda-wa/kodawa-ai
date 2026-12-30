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
      getTitle: () => '',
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

import { AiBrowser, DRAFT, scaleBounds } from '../src/main/browser/ai-browser';
import { clearFilesState, emptyFilesState, loadFilesState, saveFilesState } from '../src/renderer/src/panes/files-state';

function makeBrowser(zoom = 1) {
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
    webContents: { getZoomFactor: () => zoom },
    on: vi.fn(),
  };
  const states: Array<{ visible: boolean; reveal: number }> = [];
  const browser = new AiBrowser(win as never, (s) => states.push(s));
  return { browser, states };
}

describe('scaleBounds', () => {
  it('converts CSS pixels to DIPs by the zoom factor', () => {
    expect(scaleBounds({ x: 100, y: 50, width: 400, height: 300 }, 0.9)).toEqual({ x: 90, y: 45, width: 360, height: 270 });
    expect(scaleBounds({ x: 100, y: 50, width: 400, height: 300 }, 1.25)).toEqual({ x: 125, y: 63, width: 500, height: 375 });
  });

  it('ignores a missing or invalid zoom factor', () => {
    expect(scaleBounds({ x: 1, y: 2, width: 3, height: 4 }, 0)).toEqual({ x: 1, y: 2, width: 3, height: 4 });
    expect(scaleBounds({ x: 1, y: 2, width: 3, height: 4 }, NaN)).toEqual({ x: 1, y: 2, width: 3, height: 4 });
  });
});

describe('AiBrowser reveal', () => {
  beforeEach(() => {
    views.length = 0;
  });

  it('counts every reveal, also while already visible', () => {
    const { browser, states } = makeBrowser();
    browser.reveal(DRAFT);
    browser.reveal(DRAFT);
    expect(states.at(-1)).toMatchObject({ visible: true, reveal: 2 });
    // Each call produced a state the app can react to.
    expect(new Set(states.map((s) => s.reveal))).toEqual(new Set([1, 2]));
  });

  it('applies the zoom factor to the native view', () => {
    const { browser } = makeBrowser(0.9);
    browser.page(DRAFT);
    browser.setBounds({ x: 100, y: 100, width: 500, height: 400 });
    browser.setVisible(true);
    expect(views[0]!.setBounds).toHaveBeenLastCalledWith({ x: 90, y: 90, width: 450, height: 360 });
  });

  it('gives every chat its own page and shows only the open chat\'s', async () => {
    const { browser, states } = makeBrowser();
    browser.setVisible(true);
    browser.setBounds({ x: 900, y: 80, width: 600, height: 700 });
    browser.focus('chat-a');
    const a = browser.page('chat-a');
    const b = browser.page('chat-b');
    expect(a).not.toBe(b);
    await browser.open('chat-b', 'example.com');
    expect(b.getURL()).toBe('https://example.com');
    expect(a.getURL()).toBe('');
    // A chat in the background never takes over the panel or its address bar.
    const before = states.length;
    browser.reveal('chat-b');
    expect(states.length).toBe(before);
    expect(browser.getState().url).toBe('');
    expect(views[0]!.setVisible).toHaveBeenLastCalledWith(true);
    expect(views[1]!.setVisible).toHaveBeenLastCalledWith(false);
    browser.focus('chat-b');
    expect(browser.getState().url).toBe('https://example.com');
    expect(views[0]!.setVisible).toHaveBeenLastCalledWith(false);
    expect(views[1]!.setVisible).toHaveBeenLastCalledWith(true);
  });

  it('hands the page of a new chat to that chat once it has an id', async () => {
    const { browser } = makeBrowser();
    await browser.open(DRAFT, 'kodawa.dev');
    browser.focus('new-chat');
    expect(browser.existing('new-chat')?.getURL()).toBe('https://kodawa.dev');
    expect(browser.existing(DRAFT)).toBeNull();
  });

  it('keeps at most eight pages and never closes the one on screen', () => {
    const { browser } = makeBrowser();
    browser.focus('chat-0');
    for (let i = 0; i < 10; i++) browser.page(`chat-${i}`);
    expect(views.filter((v) => v.webContents.close.mock.calls.length > 0)).toHaveLength(2);
    expect(views[0]!.webContents.close).not.toHaveBeenCalled();
    expect(browser.existing('chat-0')).not.toBeNull();
    expect(browser.existing('chat-1')).toBeNull();
  });

  it('waits for real bounds before a capture', async () => {
    const { browser } = makeBrowser();
    expect(await browser.waitForBounds(120)).toBe(false);
    setTimeout(() => browser.setBounds({ x: 0, y: 0, width: 500, height: 400 }), 60);
    expect(await browser.waitForBounds(1000)).toBe(true);
    // A covered panel keeps the size it had, so a capture does not wait again.
    browser.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    expect(await browser.waitForBounds(120)).toBe(true);
  });

  it('never draws the open page outside the panel', () => {
    const { browser } = makeBrowser();
    browser.focus('chat-a');
    browser.page('chat-a');
    const panel = { x: 1220, y: 92, width: 760, height: 1100 };
    // The panel is opened but has not reported where it is yet: the page waits hidden instead of covering the chat.
    browser.setVisible(true);
    expect(views[0]!.setVisible).toHaveBeenLastCalledWith(false);
    browser.setBounds(panel);
    expect(views[0]!.setBounds).toHaveBeenLastCalledWith(panel);
    expect(views[0]!.setVisible).toHaveBeenLastCalledWith(true);
    // Settings, a resize or another pane reports an empty rectangle: the page hides and keeps its size.
    browser.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    expect(views[0]!.setVisible).toHaveBeenLastCalledWith(false);
    expect(views[0]!.setBounds).toHaveBeenLastCalledWith(panel);
    // A page made while the panel is covered stays hidden too.
    browser.focus('chat-b');
    browser.page('chat-b');
    expect(views[1]!.setVisible).toHaveBeenLastCalledWith(false);
    expect(views[1]!.setBounds).toHaveBeenLastCalledWith(panel);
    // The panel is back: the open chat's page shows in it again.
    browser.setBounds({ ...panel, width: 700 });
    expect(views[1]!.setVisible).toHaveBeenLastCalledWith(true);
    expect(views[1]!.setBounds).toHaveBeenLastCalledWith({ ...panel, width: 700 });
    expect(views[0]!.setVisible).toHaveBeenLastCalledWith(false);
  });
});

describe('Files pane state store', () => {
  beforeEach(() => clearFilesState());

  it('keeps the tree per folder and starts empty for a new one', () => {
    expect(loadFilesState('C:\\proj').root).toBeNull();
    saveFilesState('C:\\proj', { ...emptyFilesState(), root: 'C:\\proj', open: new Set(['C:\\proj\\src']), selected: 'C:\\proj\\a.ts' });
    const back = loadFilesState('C:\\proj');
    expect(back.root).toBe('C:\\proj');
    expect(back.open.has('C:\\proj\\src')).toBe(true);
    expect(loadFilesState('C:\\other').selected).toBeNull();
    expect(loadFilesState(null).root).toBeNull();
  });

  it('stores only the position, never listings or previews', () => {
    expect(Object.keys(emptyFilesState()).sort()).toEqual(['open', 'root', 'selected']);
  });
});
