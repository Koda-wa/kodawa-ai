import { useEffect, useRef, useState, type ReactNode } from 'react';

export interface PickOption<T extends string> {
  id: T;
  label: string;
  note: string;
}

interface Props<T extends string> {
  /** Accessible name prefix, e.g. "Effort". */
  name: string;
  value: T;
  options: ReadonlyArray<PickOption<T>>;
  onChange: (id: T) => void;
  icon?: ReactNode;
  tone?: 'warn';
  title?: string;
}

/** A small menu button for the composer: shows the current choice and opens a short list above it. */
export function Picker<T extends string>({ name, value, options, onChange, icon, tone, title }: Props<T>) {
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);
  const current = options.find((o) => o.id === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);

  const choose = (o: PickOption<T> | undefined) => {
    if (!o) return;
    onChange(o.id);
    setOpen(false);
  };

  return (
    <div className="picker" ref={boxRef}>
      <button
        type="button"
        className={`picker-trigger${tone ? ` ${tone}` : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${name}: ${current?.label ?? ''}`}
        title={title ?? current?.note}
        onClick={() => {
          setCursor(Math.max(0, options.findIndex((o) => o.id === value)));
          setOpen((v) => !v);
        }}
        onKeyDown={(e) => {
          if (!open) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setCursor((c) => (c + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length);
          } else if (e.key === 'Enter') {
            e.preventDefault();
            choose(options[cursor]);
          } else if (e.key === 'Escape') setOpen(false);
        }}
      >
        {icon}
        <span>{current?.label}</span>
        <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
          <path d="M3 7.5 6 4.5l3 3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div className="picker-pop" role="listbox" aria-label={name}>
          {options.map((o, n) => (
            <div
              key={o.id}
              role="option"
              aria-selected={o.id === value}
              className={`picker-row${n === cursor ? ' cursor' : ''}`}
              onMouseEnter={() => setCursor(n)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(o)}
            >
              <span className="picker-text">
                <span className="picker-label">{o.label}</span>
                <span className="picker-note">{o.note}</span>
              </span>
              <span className="model-check" aria-hidden="true">
                {o.id === value ? '✓' : ''}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Five bars, filled up to the chosen effort level. */
export function EffortIcon({ level }: { level: number }) {
  return (
    <svg viewBox="0 0 16 12" width="14" height="11" aria-hidden="true" className="effort-icon">
      {[0, 1, 2, 3, 4].map((n) => (
        <rect key={n} x={n * 3.2} y={9 - n * 2} width="2.2" height={3 + n * 2} rx="0.8" fill="currentColor" opacity={n <= level ? 1 : 0.28} />
      ))}
    </svg>
  );
}

export function ModeIcon({ mode }: { mode: string }) {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
      {mode === 'full' ? (
        <path d="M8 1.5 9.6 6h4.9l-4 2.9 1.5 4.6L8 10.7l-4 2.8 1.5-4.6-4-2.9h4.9z" fill="currentColor" />
      ) : mode === 'edits' ? (
        <path d="M10.8 2.2a1.6 1.6 0 0 1 2.3 2.3l-7.5 7.5-3.1.8.8-3.1z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      ) : (
        <path d="M8 1.8 13.2 4v4c0 3-2.2 5.3-5.2 6.2C5 13.3 2.8 11 2.8 8V4z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      )}
    </svg>
  );
}
