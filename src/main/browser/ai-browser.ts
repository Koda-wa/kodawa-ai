import { BrowserWindow, WebContentsView, session, type Rectangle, type WebContents } from 'electron';
import type { BrowserState } from '@shared/ipc-types';

/** What the address bar or the AI typed, as a URL: local servers over http, words as a web search. */
export function normalizeAddress(input: string): string {
  const s = input.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return s;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(s)) return `http://${s}`;
  if (/\s/.test(s) || !/^[^/]+\.[a-z]{2,}(?::\d+)?(\/|$)/i.test(s)) return `https://duckduckgo.com/?q=${encodeURIComponent(s)}`;
  return `https://${s}`;
}

/** CSS-pixel bounds scaled by the page zoom factor into the DIPs a native view takes. */
export function scaleBounds(b: Rectangle, zoom: number): Rectangle {
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  return { x: Math.round(b.x * z), y: Math.round(b.y * z), width: Math.round(b.width * z), height: Math.round(b.height * z) };
}

/** The page of a window that has no chat open yet; it moves to the chat once the chat gets its id. */
export const DRAFT = 'draft';
const PARTITION = 'persist:ai-browser';
/** Chats (and helper agents) with a browser at once; past this, the one used longest ago that is not on screen is closed. */
const MAX_PAGES = 8;
/** Tabs one chat keeps open; opening one more closes its tab used longest ago. */
export const MAX_TABS = 8;
/** A chat's browser nobody has used for this long, and that is not on screen, is closed. */
const IDLE_MS = 20 * 60_000;
/** The size a page lays out at before the panel has been shown once. */
const DEFAULT_BOUNDS: Rectangle = { x: 0, y: 0, width: 1024, height: 768 };

interface Tab {
  id: string;
  view: WebContentsView;
  used: number;
}

/** One chat's browser: its tabs, and the one in front. */
interface Page {
  tabs: Tab[];
  active: string;
  used: number;
}

let nextTab = 0;

/**
 * The AI's own browser, shown in the app's right panel. Every chat, and every helper agent, gets a browser of its own
 * with tabs, so chats that run at the same time never steer each other's pages. The panel shows the front tab of the
 * chat that is open; everything else keeps working hidden. Tabs stay attached to the window while hidden, because a
 * page that was never in a window cannot be captured. All tabs share one session partition, which never shares
 * cookies or logins with the user's Zen browser.
 */
export class AiBrowser {
  private readonly pages = new Map<string, Page>();
  private shown = DRAFT;
  private visible = false;
  /** The panel's last real rectangle, in CSS pixels; empty until the panel has reported a size once. */
  private bounds: Rectangle = { x: 0, y: 0, width: 0, height: 0 };
  /** The panel's latest report had a size: it is on screen and nothing covers it. */
  private onScreen = false;
  private revealCount = 0;

  constructor(
    private readonly win: BrowserWindow,
    private readonly onState: (state: BrowserState) => void,
  ) {
    // Pages the AI opens get no microphone, camera, clipboard, notifications, location, downloads or app launching.
    const ses = session.fromPartition(PARTITION);
    ses.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
    ses.setDevicePermissionHandler(() => false);
    ses.on('will-download', (e) => e.preventDefault());
    const sweep = setInterval(() => this.sweep(), 60_000);
    win.on('closed', () => clearInterval(sweep));
  }

  private makeTab(): Tab {
    const view = new WebContentsView({
      webPreferences: {
        partition: PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        // alert() and confirm() would otherwise freeze the page (and the AI's tools) until someone clicks.
        disableDialogs: true,
        // A hidden page belongs to a chat that is still working: its timers must not slow down.
        backgroundThrottling: false,
      },
    });
    view.setBackgroundColor('#ffffff');
    const tab: Tab = { id: `t${++nextTab}`, view, used: Date.now() };
    const wc = view.webContents;
    // Pop-ups and links that ask for a new window open in a new tab of the same chat, in front.
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) {
        const owner = this.ownerOf(view);
        if (owner) void this.newTab(owner, url).catch(() => undefined);
        else void wc.loadURL(url);
      }
      return { action: 'deny' };
    });
    // Only web pages: no file://, no app protocols such as ms-officecmd: or vscode://.
    const webOnly = (e: { preventDefault: () => void }, url: string) => {
      if (!/^https?:\/\//i.test(url) && url !== 'about:blank') e.preventDefault();
    };
    wc.on('will-navigate', (e) => webOnly(e, e.url));
    wc.on('will-frame-navigate', (e) => webOnly(e, e.url));
    wc.on('will-redirect', (e) => webOnly(e, e.url));
    // Tabs of the chat on screen drive the panel's tab strip and address bar.
    const emit = () => {
      if (this.ownerOf(view) === this.shown) this.emitState();
    };
    wc.on('did-navigate', emit);
    wc.on('did-navigate-in-page', emit);
    wc.on('page-title-updated', emit);
    wc.on('did-start-loading', emit);
    wc.on('did-stop-loading', emit);
    this.win.contentView.addChildView(view);
    view.setBounds(this.nativeBounds());
    view.setVisible(false);
    return tab;
  }

  private ownerOf(view: WebContentsView): string | null {
    for (const [key, p] of this.pages) if (p.tabs.some((t) => t.view === view)) return key;
    return null;
  }

  private front(p: Page | undefined): Tab | undefined {
    return p?.tabs.find((t) => t.id === p.active) ?? p?.tabs[0];
  }

  private pageOf(key: string): Page {
    let p = this.pages.get(key);
    if (!p) {
      const tab = this.makeTab();
      p = { tabs: [tab], active: tab.id, used: Date.now() };
      this.pages.set(key, p);
      this.trim();
      this.layout();
    }
    return p;
  }

  /** The front tab of a chat or helper agent, made on first use. */
  page(key: string): WebContents {
    const p = this.pageOf(key);
    const tab = this.front(p)!;
    p.used = tab.used = Date.now();
    return tab.view.webContents;
  }

  /** The front tab of a chat or helper, if it has one, without making one. */
  existing(key: string): WebContents | null {
    return this.front(this.pages.get(key))?.view.webContents ?? null;
  }

  isShown(key: string): boolean {
    return key === this.shown;
  }

  /** A chat's tabs, in order, with the front one marked. */
  tabs(key: string): Array<{ id: string; title: string; url: string; active: boolean; loading: boolean }> {
    const p = this.pages.get(key);
    if (!p) return [];
    return p.tabs.map((t) => ({
      id: t.id,
      title: t.view.webContents.getTitle(),
      url: t.view.webContents.getURL(),
      active: t.id === this.front(p)?.id,
      loading: t.view.webContents.isLoading(),
    }));
  }

  /** Opens a new tab in front, with an address or empty; a chat at its limit closes its tab used longest ago. */
  async newTab(key: string, url?: string): Promise<WebContents> {
    const p = this.pageOf(key);
    const fresh = p.tabs.length === 1 && !p.tabs[0]!.view.webContents.getURL();
    // A chat's first tab that never loaded anything is used instead of opening a second, empty one.
    const tab = fresh ? p.tabs[0]! : this.makeTab();
    if (!fresh) p.tabs.push(tab);
    p.active = tab.id;
    p.used = tab.used = Date.now();
    while (p.tabs.length > MAX_TABS) {
      const oldest = p.tabs.filter((t) => t.id !== p.active).sort((a, b) => a.used - b.used)[0];
      if (!oldest) break;
      this.closeTab(key, oldest.id);
    }
    this.layout();
    this.reveal(key);
    this.emitState();
    if (url) await this.load(tab.view.webContents, url);
    return tab.view.webContents;
  }

  /** Brings a tab to the front. */
  switchTab(key: string, tabId: string): boolean {
    const p = this.pages.get(key);
    const tab = p?.tabs.find((t) => t.id === tabId);
    if (!p || !tab) return false;
    p.active = tab.id;
    p.used = tab.used = Date.now();
    this.layout();
    this.emitState();
    return true;
  }

  /** Closes a tab; the tab next to it comes to the front. Closing the last tab closes the chat's browser. */
  closeTab(key: string, tabId: string): boolean {
    const p = this.pages.get(key);
    const at = p?.tabs.findIndex((t) => t.id === tabId) ?? -1;
    if (!p || at < 0) return false;
    const [tab] = p.tabs.splice(at, 1);
    this.dispose(tab!);
    if (!p.tabs.length) this.pages.delete(key);
    else if (p.active === tabId) p.active = (p.tabs[at] ?? p.tabs[at - 1])!.id;
    this.layout();
    this.emitState();
    return true;
  }

  /**
   * The window now shows this chat (null: a new chat without an id yet), so its tabs go in the panel. A new chat
   * takes over the tabs opened before it had an id.
   */
  focus(chatId: string | null): void {
    const key = chatId ?? DRAFT;
    if (key !== DRAFT && this.shown === DRAFT && !this.pages.has(key)) {
      const draft = this.pages.get(DRAFT);
      if (draft) {
        this.pages.delete(DRAFT);
        this.pages.set(key, draft);
      }
    }
    this.shown = key;
    this.layout();
    this.emitState();
  }

  /** Puts every tab at the panel's place; only the open chat's front tab is drawn, on top. */
  private layout(): void {
    const bounds = this.nativeBounds();
    for (const [key, p] of this.pages) {
      const front = this.front(p);
      for (const t of p.tabs) {
        if (!this.win.contentView.children.includes(t.view)) this.win.contentView.addChildView(t.view);
        t.view.setBounds(bounds);
        t.view.setVisible(this.drawn(key) && t === front);
      }
    }
    const top = this.front(this.pages.get(this.shown));
    // Adding a view that is already there moves it to the top.
    if (top && this.drawn(this.shown)) this.win.contentView.addChildView(top.view);
  }

  /**
   * Only the open chat's front tab is drawn, and only while the panel is on screen with nothing over it. A native view
   * always sits above the app's own content, so a page drawn anywhere else would cover the chat.
   */
  private drawn(key: string): boolean {
    return this.visible && this.onScreen && key === this.shown;
  }

  private dispose(tab: Tab): void {
    if (this.win.contentView.children.includes(tab.view)) this.win.contentView.removeChildView(tab.view);
    if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
  }

  private close(key: string): void {
    const p = this.pages.get(key);
    if (!p) return;
    this.pages.delete(key);
    for (const t of p.tabs) this.dispose(t);
  }

  /** Keeps at most MAX_PAGES chats' browsers: the one used longest ago that is not on screen goes first. */
  private trim(): void {
    while (this.pages.size > MAX_PAGES) {
      const oldest = [...this.pages.entries()].filter(([key]) => key !== this.shown).sort((a, b) => a[1].used - b[1].used)[0];
      if (!oldest) return;
      this.close(oldest[0]);
    }
  }

  private sweep(): void {
    const now = Date.now();
    for (const [key, p] of [...this.pages]) if (key !== this.shown && now - p.used > IDLE_MS) this.close(key);
  }

  getState(): BrowserState {
    const wc = this.front(this.pages.get(this.shown))?.view.webContents;
    const url = wc?.getURL() ?? '';
    return {
      visible: this.visible,
      reveal: this.revealCount,
      url: url === 'about:blank' ? '' : url,
      title: wc?.getTitle() ?? '',
      loading: wc?.isLoading() ?? false,
      canGoBack: wc?.navigationHistory.canGoBack() ?? false,
      canGoForward: wc?.navigationHistory.canGoForward() ?? false,
      tabs: this.tabs(this.shown).map((t) => ({ ...t, url: t.url === 'about:blank' ? '' : t.url })),
    };
  }

  /** Signs the AI browser out of every site: cookies, storage and cache of its own session. */
  async clearData(): Promise<void> {
    const ses = session.fromPartition(PARTITION);
    await ses.clearStorageData();
    await ses.clearCache();
  }

  emitState(): void {
    this.onState(this.getState());
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.layout();
    this.emitState();
  }

  /**
   * The panel's rectangle. An empty one means the pane is covered (Settings, a resize) or another pane took its place:
   * the page then hides and keeps its last size, so it still has a viewport the AI can read and click.
   */
  setBounds(bounds: Rectangle): void {
    const width = Math.max(0, Math.round(bounds.width));
    const height = Math.max(0, Math.round(bounds.height));
    this.onScreen = width >= 2 && height >= 2;
    if (this.onScreen) this.bounds = { x: Math.round(bounds.x), y: Math.round(bounds.y), width, height };
    this.layout();
  }

  /**
   * The panel's rectangle comes in CSS pixels; native views are placed in DIPs, which differ by the page zoom. Before the
   * panel has a size, pages lay out at a common screen size, so a hidden page still has a viewport to read and click.
   */
  private nativeBounds(): Rectangle {
    if (this.bounds.width < 2 || this.bounds.height < 2) return DEFAULT_BOUNDS;
    return scaleBounds(this.bounds, this.win.webContents.getZoomFactor());
  }

  /** The AI is using a page: when it is the open chat's page, show the panel and bring its tab to the front. */
  reveal(key: string): void {
    if (key !== this.shown) return;
    this.revealCount += 1;
    if (!this.visible) this.setVisible(true);
    else this.emitState();
  }

  /** Waits until the panel has reported a real size once, so a capture of the page on screen is not of an empty view. */
  async waitForBounds(ms = 1500): Promise<boolean> {
    const end = Date.now() + ms;
    while (this.bounds.width < 2 || this.bounds.height < 2) {
      if (Date.now() >= end) return false;
      await new Promise((r) => setTimeout(r, 50));
    }
    return true;
  }

  /** Loads an address; a newer navigation that replaces it (the user typing another address) is not an error. */
  private async load(wc: WebContents, url: string): Promise<void> {
    const target = normalizeAddress(url);
    if (!/^https?:\/\//i.test(target)) throw new Error('Only http and https pages can be opened.');
    try {
      await wc.loadURL(target);
    } catch (e) {
      if (/ERR_ABORTED|\(-3\)/.test((e as Error).message)) return;
      throw e;
    }
  }

  /** Opens an address in a chat's front tab. */
  async open(key: string, url: string): Promise<void> {
    const wc = this.page(key);
    this.reveal(key);
    await this.load(wc, url);
  }

  /** The panel's own controls work on the front tab of the chat on screen. */
  openShown(url: string): Promise<void> {
    return this.open(this.shown, url);
  }

  newTabShown(url?: string): Promise<unknown> {
    return this.newTab(this.shown, url);
  }

  switchTabShown(tabId: string): boolean {
    return this.switchTab(this.shown, tabId);
  }

  closeTabShown(tabId: string): boolean {
    return this.closeTab(this.shown, tabId);
  }

  back(): void {
    const wc = this.existing(this.shown);
    if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  }

  forward(): void {
    const wc = this.existing(this.shown);
    if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
  }

  reload(): void {
    this.existing(this.shown)?.reload();
  }
}
