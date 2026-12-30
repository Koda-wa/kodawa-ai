import { useLayoutEffect, useRef, useState } from 'react';
import type { BrowserState, BrowserTab } from '@shared/ipc-types';

interface Props {
  state: BrowserState;
  /** True while something covers the pane (a dialog, a menu, a resize): the native view would sit on top of it. */
  suspended: boolean;
}

const HIDDEN = { x: 0, y: 0, width: 0, height: 0 };

/** What a tab is called: its title, else its site, else New tab. */
export function tabName(t: Pick<BrowserTab, 'title' | 'url'>): string {
  if (t.title && t.title !== t.url) return t.title;
  if (!t.url) return 'New tab';
  try {
    return new URL(t.url).hostname.replace(/^www\./, '');
  } catch {
    return t.url;
  }
}

/** The tabs of the chat's browser: click to switch, × to close, + for a new one. */
function Tabs({ tabs, onNew }: { tabs: BrowserTab[]; onNew: () => void }) {
  return (
    <div className="browser-tabs" role="tablist" aria-label="Browser tabs">
      {tabs.map((t) => (
        <div key={t.id} className={t.active ? 'browser-tab active' : 'browser-tab'}>
          <button
            type="button"
            role="tab"
            aria-selected={t.active}
            className="browser-tab-btn"
            title={t.url || 'New tab'}
            onClick={() => void window.kodawa.invoke('browser:switchTab', t.id)}
          >
            {t.loading && <span className="browser-tab-load" aria-hidden="true" />}
            <span className="browser-tab-name">{tabName(t)}</span>
          </button>
          <button type="button" className="browser-tab-x" aria-label={`Close tab ${tabName(t)}`} onClick={() => void window.kodawa.invoke('browser:closeTab', t.id)}>
            ×
          </button>
        </div>
      ))}
      <button type="button" className="browser-tab-new" aria-label="New tab" onClick={onNew}>
        +
      </button>
    </div>
  );
}

/** The AI browser pane. The page itself is a native view that main places over `.browser-view`. */
export function BrowserPane({ state, suspended }: Props) {
  const viewRef = useRef<HTMLDivElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  // While the user types, show their draft; otherwise show the page's current URL.
  const [draft, setDraft] = useState<string | null>(null);
  const address = draft ?? state.url;

  useLayoutEffect(() => {
    const el = viewRef.current;
    if (!el) return;
    const report = () => {
      const r = el.getBoundingClientRect();
      const rect = suspended ? HIDDEN : { x: r.left, y: r.top, width: r.width, height: r.height };
      void window.kodawa.invoke('browser:setBounds', rect);
    };
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    window.addEventListener('resize', report);
    const panel = el.closest('.sidepanel');
    panel?.addEventListener('animationend', report);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', report);
      panel?.removeEventListener('animationend', report);
      // Another pane takes this place: move the page out of the way.
      void window.kodawa.invoke('browser:setBounds', HIDDEN);
    };
  }, [suspended]);

  return (
    <section className="browser" aria-label="AI browser">
      <Tabs
        tabs={state.tabs}
        onNew={() =>
          void window.kodawa.invoke('browser:newTab', undefined).then(() => {
            setDraft('');
            addressRef.current?.focus();
          })
        }
      />
      <div className="browser-bar">
        <button type="button" className="icon" aria-label="Back" disabled={!state.canGoBack} onClick={() => void window.kodawa.invoke('browser:back', undefined)}>
          ‹
        </button>
        <button type="button" className="icon" aria-label="Forward" disabled={!state.canGoForward} onClick={() => void window.kodawa.invoke('browser:forward', undefined)}>
          ›
        </button>
        <button type="button" className="icon" aria-label="Reload" onClick={() => void window.kodawa.invoke('browser:reload', undefined)}>
          ↻
        </button>
        <form
          className="address"
          onSubmit={(e) => {
            e.preventDefault();
            setDraft(null);
            if (address.trim()) void window.kodawa.invoke('browser:navigate', address.trim());
          }}
        >
          <input
            ref={addressRef}
            value={address}
            aria-label="Address"
            spellCheck={false}
            placeholder="Search or enter address"
            onFocus={(e) => {
              // A new tab starts with an empty draft; any other tab starts from its address.
              setDraft((d) => d ?? state.url);
              e.target.select();
            }}
            onBlur={() => setDraft(null)}
            onChange={(e) => setDraft(e.target.value)}
          />
        </form>
      </div>
      <div className={`browser-loading${state.loading ? ' on' : ''}`} />
      <div ref={viewRef} className="browser-view">
        {!state.url && <p className="muted">The AI opens pages here. You can also type an address above.</p>}
      </div>
    </section>
  );
}
