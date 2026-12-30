import { useState, type ReactNode } from 'react';

/** Long enough to fold: a big paste (a log, a key file, a document) shows its first lines until opened. */
export function isLong(text: string): boolean {
  return text.length > 1200 || text.split('\n').length > 16;
}

/** Folds a long user message to its first lines, with a button for the rest. Short messages pass through. */
export function Fold({ text, children }: { text: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  if (!isLong(text)) return <>{children}</>;
  return (
    <div className={`fold${open ? ' open' : ''}`}>
      <div className="fold-body">{children}</div>
      <button type="button" className="fold-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? 'Show less' : `Show all (${text.length.toLocaleString('en-US')} characters)`}
      </button>
    </div>
  );
}
