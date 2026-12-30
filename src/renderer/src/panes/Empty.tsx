import type { ReactNode } from 'react';

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="pane-empty">
      <p className="pane-empty-title">{title}</p>
      {children && <p className="muted">{children}</p>}
    </div>
  );
}
