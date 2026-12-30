import { useEffect, useRef, type ReactNode } from 'react';
import type { PaneId } from '@shared/ipc-types';
import { IconClose } from './icons';
import { PANES } from './panes/meta';

interface Props {
  tabs: PaneId[];
  active: PaneId;
  badges: Partial<Record<PaneId, ReactNode>>;
  onActivate: (id: PaneId) => void;
  onClose: (id: PaneId) => void;
  onWidth: (px: number) => void;
  onResizing: (on: boolean) => void;
  children: ReactNode;
}

const MIN = 320;

/** The right-side panel: tabs for open panes and a handle on its left edge to resize it. */
export function SidePanel({ tabs, active, badges, onActivate, onClose, onWidth, onResizing, children }: Props) {
  const dragging = useRef(false);
  const tabsRef = useRef<HTMLDivElement>(null);

  // A tab that does not fit is scrolled into view when it becomes active.
  useEffect(() => {
    tabsRef.current?.querySelector<HTMLElement>('.sidepanel-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, tabs.length]);
  const clamp = (px: number) => Math.round(Math.max(MIN, Math.min(px, window.innerWidth - 620)));
  const endDrag = () => {
    if (!dragging.current) return;
    dragging.current = false;
    onResizing(false);
  };

  return (
    <aside className="sidepanel" aria-label="Side panel">
      <div
        className="sidepanel-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the panel"
        tabIndex={0}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          dragging.current = true;
          onResizing(true);
        }}
        onPointerMove={(e) => dragging.current && onWidth(clamp(window.innerWidth - e.clientX))}
        onPointerUp={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
          endDrag();
        }}
        // The drag can also end without a pointerup (the window loses focus, the pointer is cancelled). A resize left
        // running would keep the browser page hidden.
        onLostPointerCapture={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={(e) => {
          const el = e.currentTarget.parentElement;
          if (!el || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
          e.preventDefault();
          onWidth(clamp(el.getBoundingClientRect().width + (e.key === 'ArrowLeft' ? 40 : -40)));
        }}
      />
      <div className="sidepanel-tabs">
        <div
          ref={tabsRef}
          className="sidepanel-tabs-scroll"
          role="tablist"
          aria-label="Open panes"
          onWheel={(e) => {
            // A plain mouse wheel scrolls the strip sideways.
            if (e.deltaY && !e.deltaX) e.currentTarget.scrollLeft += e.deltaY;
          }}
        >
          {tabs.map((id) => {
            const p = PANES[id];
            const Icon = p.icon;
            return (
              <div key={id} className={`sidepanel-tab${id === active ? ' active' : ''}`}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={id === active}
                  className="sidepanel-tab-btn"
                  title={p.shortcut ? `${p.label} (${p.shortcut})` : p.label}
                  onClick={() => onActivate(id)}
                >
                  <Icon size={14} />
                  <span className="sidepanel-tab-label">{p.tab}</span>
                  {badges[id]}
                </button>
                <button type="button" className="sidepanel-tab-x" aria-label={`Close ${p.label}`} onClick={() => onClose(id)}>
                  <IconClose size={12} />
                </button>
              </div>
            );
          })}
        </div>
      </div>
      <div className="sidepanel-body" role="tabpanel">
        {children}
      </div>
    </aside>
  );
}
