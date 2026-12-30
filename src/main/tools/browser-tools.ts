import type { WebContents } from 'electron';
import { DRAFT, type AiBrowser } from '../browser/ai-browser';
import type { Tool, ToolContext, ToolResult } from './types';

const MAX_TEXT = 6000;

/**
 * Runs inside the page. Tags visible interactive elements with data-kodawa-id and returns a compact
 * text view: numbered elements first, then the page's readable text.
 */
const SNAPSHOT_SCRIPT = `(() => {
  document.querySelectorAll('[data-kodawa-id]').forEach((el) => el.removeAttribute('data-kodawa-id'));
  const sel = 'a[href], button, input:not([type=hidden]), textarea, select, summary, [role=button], [role=link], [role=tab], [role=menuitem], [contenteditable=true], [onclick]';
  const items = [];
  let n = 0;
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (r.width < 2 || r.height < 2 || style.visibility === 'hidden' || style.display === 'none') continue;
    if (r.bottom < -200 || r.top > innerHeight * 3) continue;
    const id = ++n;
    el.setAttribute('data-kodawa-id', String(id));
    const tag = el.tagName.toLowerCase();
    const kind = el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'input' ? 'input:' + (el.type || 'text') : tag);
    const label = (el.getAttribute('aria-label') || el.innerText || el.value || el.placeholder || el.title || el.name || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
    const extra = tag === 'a' ? ' -> ' + (el.getAttribute('href') || '').slice(0, 80) : el.placeholder ? ' (placeholder: ' + el.placeholder.slice(0, 40) + ')' : '';
    items.push('[' + id + '] ' + kind + ' "' + label + '"' + extra);
    if (n >= 150) break;
  }
  const text = (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').trim();
  return { url: location.href, title: document.title, elements: items, text, scrollY: Math.round(scrollY), height: document.documentElement.scrollHeight, viewport: innerHeight };
})()`;

interface Snapshot {
  url: string;
  title: string;
  elements: string[];
  text: string;
  scrollY: number;
  height: number;
  viewport: number;
}

const STEP_TIMEOUT_MS = 20_000;
/** A world of its own for our scripts, so a page cannot patch the built-ins they use. */
const WORLD_ID = 1999;

/** Settles with the promise, or rejects after the time limit or when the chat is stopped. */
function limit<T>(promise: Promise<T>, signal: AbortSignal | undefined, what: string, ms = STEP_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    const timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms / 1000} s.`)), ms);
    const onAbort = () => reject(new Error('aborted'));
    signal?.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

/** Runs a script in the page's DOM from our isolated world, with a time limit. */
function inPage<T>(wc: WebContents, code: string, signal?: AbortSignal, gesture = false): Promise<T> {
  return limit(wc.executeJavaScriptInIsolatedWorld(WORLD_ID, [{ code }], gesture) as Promise<T>, signal, 'The page');
}

/** Whose page a call works on: a helper agent's own, else its chat's. Chats running at once never share a page. */
export function pageKey(ctx: ToolContext): string {
  return ctx.agentId ?? ctx.chatId ?? DRAFT;
}

/** Calls on the same page take turns; different pages run side by side. */
const queues = new Map<string, Promise<unknown>>();
function exclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => undefined);
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return run;
}

async function snapshot(wc: WebContents, signal?: AbortSignal): Promise<string> {
  const s = await inPage<Snapshot>(wc, SNAPSHOT_SCRIPT, signal);
  const text = s.text.length > MAX_TEXT ? `${s.text.slice(0, MAX_TEXT)}\n[... ${s.text.length - MAX_TEXT} more characters]` : s.text;
  return [
    `URL: ${s.url}`,
    `Title: ${s.title}`,
    `Scroll: ${s.scrollY}/${Math.max(0, s.height - s.viewport)} px`,
    '',
    'Interactive elements (use the number with browser_click / browser_type):',
    ...(s.elements.length ? s.elements : ['(none found)']),
    '',
    'Page text:',
    text || '(empty)',
  ].join('\n');
}

async function settle(wc: WebContents, ms = 1200, signal?: AbortSignal): Promise<void> {
  const start = Date.now();
  await new Promise((r) => setTimeout(r, 250));
  while (wc.isLoading() && Date.now() - start < 15_000 && !signal?.aborted) await new Promise((r) => setTimeout(r, 150));
  // A page still loading after 15 s (a stalled image or stream) is read as it is.
  if (wc.isLoading()) wc.stop();
  await new Promise((r) => setTimeout(r, Math.max(0, ms - (Date.now() - start))));
}

async function elementCenter(wc: WebContents, id: number, signal?: AbortSignal): Promise<{ x: number; y: number } | null> {
  return inPage<{ x: number; y: number } | null>(
    wc,
    `(() => { const el = document.querySelector('[data-kodawa-id="${id}"]'); if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`,
    signal,
  );
}

function ok(text: string): ToolResult {
  return { text };
}

/** The tabs as the model reads them: number, title, address, and which one is in front. */
export function tabList(tabs: Array<{ title: string; url: string; active: boolean }>): string {
  if (!tabs.length) return 'No tabs are open. Open a page with browser_open.';
  return ['Tabs:', ...tabs.map((t, n) => `${n + 1}. ${t.title || 'Untitled'} - ${t.url || 'empty'}${t.active ? ' (in front)' : ''}`)].join('\n');
}

export function browserTools(browser: AiBrowser): Tool[] {
  return [
    {
      name: 'browser_open',
      title: 'Open a page',
      description:
        'Open a URL in the AI browser panel (the app\'s own browser, separate from the user\'s browser). Returns a snapshot of the page. ' +
        'Set new_tab to keep the current page open and load this one in a new tab; browser_tabs lists, switches and closes tabs.',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Full URL, e.g. https://kodawa.dev' },
          new_tab: { type: 'boolean', description: 'Open in a new tab instead of the current one.' },
        },
        required: ['url'],
        additionalProperties: false,
      },
      summarize: (i) => `${i.new_tab ? 'Opened in a new tab' : 'Opened'} ${String(i.url)}`,
      run: (i, ctx) =>
        exclusive(pageKey(ctx), async () => {
          const key = pageKey(ctx);
          if (i.new_tab === true) await browser.newTab(key);
          const wc = browser.page(key);
          try {
            await limit(browser.open(key, String(i.url)), ctx.signal, 'Loading the page');
          } catch (e) {
            if (ctx.signal.aborted) throw e;
            // A page that never finishes loading is still read as far as it got.
            wc.stop();
          }
          await settle(wc, 1200, ctx.signal);
          return ok(await snapshot(wc, ctx.signal));
        }),
    },
    {
      name: 'browser_tabs',
      title: 'Browser tabs',
      description:
        'List the tabs of your browser, bring one to the front, or close one. Tabs are numbered from 1 in the list; ' +
        'the other browser tools work on the tab in front. Open a new tab with browser_open and new_tab.',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'switch', 'close'], description: 'list (default), switch to a tab, or close a tab.' },
          tab: { type: 'number', description: 'Tab number from the list, for switch and close.' },
        },
        additionalProperties: false,
      },
      summarize: (i) => (i.action === 'switch' ? `Switched to tab ${String(i.tab)}` : i.action === 'close' ? `Closed tab ${String(i.tab)}` : 'Listed the tabs'),
      run: (i, ctx) =>
        exclusive(pageKey(ctx), async () => {
          const key = pageKey(ctx);
          const before = browser.tabs(key);
          const action = String(i.action ?? 'list');
          if (action !== 'list') {
            const n = Number(i.tab);
            const tab = Number.isInteger(n) ? before[n - 1] : undefined;
            if (!tab) return { text: `There is no tab ${String(i.tab)}. ${tabList(before)}`, isError: true };
            if (action === 'switch') browser.switchTab(key, tab.id);
            else browser.closeTab(key, tab.id);
          }
          return { text: tabList(browser.tabs(key)) };
        }),
    },
    {
      name: 'browser_snapshot',
      title: 'Read the page',
      description: 'Read the current page in the AI browser: numbered interactive elements and the visible text.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      summarize: () => 'Read the page',
      run: (_i, ctx) =>
        exclusive(pageKey(ctx), async () => {
          const wc = browser.existing(pageKey(ctx));
          if (!wc?.getURL()) return { text: 'No page is open in your browser yet. Open one with browser_open.', isError: true };
          return ok(await snapshot(wc, ctx.signal));
        }),
    },
    {
      name: 'browser_click',
      title: 'Click',
      description: 'Click an element by its number from the latest snapshot. Returns a fresh snapshot.',
      inputSchema: { type: 'object', properties: { element: { type: 'integer', description: 'Element number from the snapshot' } }, required: ['element'], additionalProperties: false },
      summarize: (i) => `Clicked element ${String(i.element)}`,
      run: (i, ctx) =>
        exclusive(pageKey(ctx), async () => {
          const wc = browser.existing(pageKey(ctx));
          if (!wc?.getURL()) return { text: 'No page is open in your browser yet. Open one with browser_open.', isError: true };
          const p = await elementCenter(wc, Number(i.element), ctx.signal);
          if (!p) return { text: `Element ${String(i.element)} not found. Take a new snapshot.`, isError: true };
          wc.sendInputEvent({ type: 'mouseMove', x: p.x, y: p.y });
          wc.sendInputEvent({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1 });
          wc.sendInputEvent({ type: 'mouseUp', x: p.x, y: p.y, button: 'left', clickCount: 1 });
          await settle(wc, 1200, ctx.signal);
          return ok(await snapshot(wc, ctx.signal));
        }),
    },
    {
      name: 'browser_type',
      title: 'Type',
      description: 'Type text into an input by its number from the latest snapshot. Replaces existing text. Set submit to press Enter afterwards.',
      inputSchema: {
        type: 'object',
        properties: {
          element: { type: 'integer', description: 'Element number from the snapshot' },
          text: { type: 'string' },
          submit: { type: 'boolean', description: 'Press Enter after typing' },
        },
        required: ['element', 'text'],
        additionalProperties: false,
      },
      summarize: (i) => `Typed "${String(i.text).slice(0, 40)}"${i.submit ? ' and pressed Enter' : ''}`,
      run: (i, ctx) =>
        exclusive(pageKey(ctx), async () => {
          const wc = browser.existing(pageKey(ctx));
          if (!wc?.getURL()) return { text: 'No page is open in your browser yet. Open one with browser_open.', isError: true };
          const found = await inPage<boolean>(
            wc,
            `(() => { const el = document.querySelector('[data-kodawa-id="${Number(i.element)}"]'); if (!el) return false;
              el.scrollIntoView({ block: 'center' }); el.focus(); if (el.select) el.select(); return true; })()`,
            ctx.signal,
            true,
          );
          if (!found) return { text: `Element ${String(i.element)} not found. Take a new snapshot.`, isError: true };
          await wc.insertText(String(i.text));
          if (i.submit) {
            wc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
            wc.sendInputEvent({ type: 'char', keyCode: '\r' });
            wc.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
          }
          await settle(wc, 1200, ctx.signal);
          return ok(await snapshot(wc, ctx.signal));
        }),
    },
    {
      name: 'browser_scroll',
      title: 'Scroll',
      description: 'Scroll the page in the AI browser up or down by most of a screen.',
      inputSchema: { type: 'object', properties: { direction: { type: 'string', enum: ['up', 'down'] } }, required: ['direction'], additionalProperties: false },
      summarize: (i) => `Scrolled ${String(i.direction)}`,
      run: (i, ctx) =>
        exclusive(pageKey(ctx), async () => {
          const wc = browser.existing(pageKey(ctx));
          if (!wc?.getURL()) return { text: 'No page is open in your browser yet. Open one with browser_open.', isError: true };
          await inPage(wc, `window.scrollBy({ top: ${i.direction === 'up' ? -1 : 1} * innerHeight * 0.8 })`, ctx.signal);
          await settle(wc, 400, ctx.signal);
          return ok(await snapshot(wc, ctx.signal));
        }),
    },
    {
      name: 'browser_screenshot',
      title: 'Screenshot',
      description: 'Take a screenshot of the visible part of the page in the AI browser, to check layout or images.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      summarize: () => 'Took a screenshot',
      run: (_i, ctx) =>
        exclusive(pageKey(ctx), async () => {
          const key = pageKey(ctx);
          const wc = browser.existing(key);
          // With no page there is nothing to show, so the user's pane stays in front.
          if (!wc?.getURL()) return { text: 'There is nothing to capture yet. Open a page with browser_open, then try again.', isError: true };
          browser.reveal(key);
          // The panel reports its size once its tab is in front; a page of a chat that is not open is captured hidden.
          const shown = browser.isShown(key) ? await limit(browser.waitForBounds(), ctx.signal, 'Showing the browser panel', 3000) : true;
          let img = await limit(wc.capturePage(), ctx.signal, 'The screenshot');
          if (img.isEmpty()) {
            const text = wc.getURL()
              ? shown
                ? 'The screenshot came back empty. Try again in a moment.'
                : 'The browser panel is covered or hidden right now, so there is nothing to capture. Try again shortly.'
              : 'There is nothing to capture yet. Open a page with browser_open, then try again.';
            return { text, isError: true };
          }
          const { width } = img.getSize();
          if (width > 1280) img = img.resize({ width: 1280 });
          return { text: `Screenshot of ${wc.getURL()}`, images: [{ format: 'jpeg', bytes: img.toJPEG(72) }] };
        }),
    },
  ];
}
