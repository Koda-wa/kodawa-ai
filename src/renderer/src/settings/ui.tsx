import { createContext, useContext, type ReactNode } from 'react';

export interface SettingsTools {
  busy: boolean;
  /** Runs an action with the busy state on; a returned message is shown at the top. */
  run: (fn: () => Promise<{ ok: boolean; message: string } | void>) => Promise<void>;
  notify: (message: string) => void;
}

export const SettingsCtx = createContext<SettingsTools>({ busy: false, run: async () => {}, notify: () => {} });
export const useSettings = () => useContext(SettingsCtx);

export function Group({ title, desc, children, actions }: { title: string; desc?: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  return (
    <section className="set-group">
      <header className="set-group-head">
        <div>
          <h3>{title}</h3>
          {desc && <p className="set-desc">{desc}</p>}
        </div>
        {actions && <div className="set-group-actions">{actions}</div>}
      </header>
      {children && <div className="set-rows">{children}</div>}
    </section>
  );
}

export function Row({ label, desc, children, stack = false }: { label: ReactNode; desc?: ReactNode; children?: ReactNode; stack?: boolean }) {
  return (
    <div className={`set-row${stack ? ' stack' : ''}`}>
      <div className="set-row-text">
        <span className="set-label">{label}</span>
        {desc && <span className="set-desc">{desc}</span>}
      </div>
      {children !== undefined && <div className="set-row-control">{children}</div>}
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <label className={`switch${disabled ? ' off' : ''}`}>
      <input type="checkbox" role="switch" aria-label={label} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="switch-track" aria-hidden="true">
        <span className="switch-knob" />
      </span>
    </label>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: Array<{ value: T; label: string }>; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Dot({ state }: { state: 'on' | 'off' | 'error' | 'busy' }) {
  return <span className={`dot-state ${state}`} aria-hidden="true" />;
}
