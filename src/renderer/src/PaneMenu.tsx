import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { PaneId } from '@shared/ipc-types';
import { IconCheck, IconPlus } from './icons';
import { PANE_ORDER, PANES } from './panes/meta';

interface Props {
  tabs: PaneId[];
  meta: Partial<Record<PaneId, ReactNode>>;
  onPick: (id: PaneId) => void;
}

/** The + button in the top bar: opens and closes panes in the side panel. */
export function PaneMenu({ tabs, meta, onPick }: Props) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const items = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    requestAnimationFrame(() => items.current[0]?.focus());
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="pane-menu" ref={wrap}>
      <button
        type="button"
        className={`ghost small pane-launch${open ? ' on' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Open a pane"
        title="Panes: changes, browser, files, terminal, side chat, tasks, plan"
        onClick={() => setOpen(!open)}
      >
        <IconPlus size={16} />
      </button>
      {open && (
        <div
          className="menu-pop"
          role="menu"
          aria-label="Panes"
          onKeyDown={(e) => {
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
            e.preventDefault();
            const i = items.current.findIndex((b) => b === document.activeElement);
            const n = PANE_ORDER.length;
            items.current[(i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n]?.focus();
          }}
        >
          {PANE_ORDER.map((id, i) => {
            const p = PANES[id];
            const Icon = p.icon;
            const on = tabs.includes(id);
            return (
              <button
                key={id}
                ref={(el) => {
                  items.current[i] = el;
                }}
                type="button"
                role="menuitemcheckbox"
                aria-checked={on}
                className={`pane-item${on ? ' on' : ''}`}
                onClick={() => {
                  setOpen(false);
                  onPick(id);
                }}
              >
                <Icon size={16} />
                <span className="menu-label">{p.label}</span>
                <span className="menu-meta">{meta[id]}</span>
                <span className="menu-key">{on ? <IconCheck size={14} /> : (p.shortcut ?? '')}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
