import { useEffect, useRef, useState } from 'react';
import type { Toolsets } from '@shared/ipc-types';
import type { ModelInfo } from '@shared/models';
import { EFFORTS, MODES, supportsEffort, type Effort, type PermissionMode } from '@shared/modes';
import { formatUsd, PRICE_SOURCE } from '@shared/prices';
import { formatBytes } from '@shared/attachments';
import { fileBadge } from './Parts';
import { ModelMenu } from './ModelMenu';
import { EffortIcon, ModeIcon, Picker } from './Picker';

interface Props {
  draft: string;
  onDraft: (v: string) => void;
  onSend: () => void;
  onStop: () => void;
  busy: boolean;
  canSend: boolean;
  /** Pictures waiting to go with the message. */
  attachments: ReadonlyArray<{ id: string; kind: 'image' | 'file'; name: string; size: number; url?: string }>;
  onFiles: (files: File[]) => void;
  onRemoveAttachment: (id: string) => void;
  /** Files are being dragged over the window. */
  dragging: boolean;
  toolsets: Toolsets;
  onToolsets: (t: Toolsets) => void;
  projectName: string | null;
  models: ModelInfo[];
  modelId: string;
  onModel: (id: string) => void;
  cost: { total: number; unknown: boolean } | null;
  mode: PermissionMode;
  onMode: (m: PermissionMode) => void;
  effort: Effort;
  onEffort: (e: Effort) => void;
  voice: { listening: boolean; speaking: boolean; status: string; onToggle: () => void };
  /** Opens Settings at Connectors. */
  onConnectors: () => void;
}

const TOOLSET_INFO: Record<keyof Toolsets, { label: string; hint: string }> = {
  desktop: { label: 'Desktop', hint: 'Your real mouse, keyboard and screen' },
  zen: { label: 'Zen', hint: 'Your own Zen browser' },
  ultracode: { label: 'Ultracode', hint: 'Big jobs split across parallel helper agents' },
};

/** Claude-style input bar: + menu on the left, mic and send on the right, cost above, model below. */
export function Composer(p: Props) {
  const [menu, setMenu] = useState(false);
  const sentAt = useRef(0);
  const menuRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(false);
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [menu]);

  const active = (Object.keys(TOOLSET_INFO) as Array<keyof Toolsets>).filter((k) => p.toolsets[k]);

  return (
    <div className="composer-wrap">
      <div className="composer-top">
        <span className="voice-status" aria-live="polite">
          {p.voice.status}
        </span>
        {p.cost && (
          <span className="cost" title={`Estimate from token counts and ${PRICE_SOURCE}${p.cost.unknown ? '. Some answers used models without a listed price.' : ''}`}>
            Session cost (estimate): {formatUsd(p.cost.total)}
            {p.cost.unknown ? '+' : ''}
            <span className="info" aria-hidden="true">
              i
            </span>
          </span>
        )}
      </div>

      <form
        className={`composer${p.voice.listening ? ' listening' : ''}${p.dragging ? ' dropping' : ''}`}
        onSubmit={(e) => {
          e.preventDefault();
          sentAt.current = Date.now();
          p.onSend();
        }}
      >
        {p.attachments.length > 0 && (
          <div className="attach-row" role="list" aria-label="Attached files">
            {p.attachments.map((a) => (
              <div key={a.id} className={a.kind === 'image' ? 'attach' : 'attach attach-file'} role="listitem" title={a.name}>
                {a.kind === 'image' ? (
                  <img src={a.url} alt={a.name} />
                ) : (
                  <>
                    <span className="file-badge" aria-hidden="true">
                      {fileBadge(a.name)}
                    </span>
                    <span className="file-text">
                      <span className="file-name">{a.name}</span>
                      <span className="file-size">{formatBytes(a.size)}</span>
                    </span>
                  </>
                )}
                <button type="button" className="attach-remove" aria-label={`Remove ${a.name}`} title="Remove" onClick={() => p.onRemoveAttachment(a.id)}>
                  <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
                    <path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                  </svg>
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="plus" ref={menuRef}>
          <button type="button" className="icon-btn" aria-label="Tools" aria-expanded={menu} title="Tools" onClick={() => setMenu((v) => !v)}>
            <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
              <path d="M10 4v12M4 10h12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
          {menu && (
            <div className="menu" role="group" aria-label="Tools for this message">
              <button
                type="button"
                className="menu-item menu-link"
                onClick={() => {
                  setMenu(false);
                  fileRef.current?.click();
                }}
              >
                <span className="check pic" aria-hidden="true" />
                <span>
                  Add files
                  <small>Pictures, videos, audio, PDFs or anything else. You can also paste or drop them here</small>
                </span>
              </button>
              {(Object.keys(TOOLSET_INFO) as Array<keyof Toolsets>).map((k) => (
                <button
                  key={k}
                  type="button"
                  className={`menu-item${p.toolsets[k] ? ' on' : ''}`}
                  aria-pressed={!!p.toolsets[k]}
                  onClick={() => p.onToolsets({ ...p.toolsets, [k]: !p.toolsets[k] })}
                >
                  <span className="check" aria-hidden="true" />
                  <span>
                    {TOOLSET_INFO[k].label}
                    <small>{TOOLSET_INFO[k].hint}</small>
                  </span>
                </button>
              ))}
              <button
                type="button"
                className="menu-item menu-link"
                onClick={() => {
                  setMenu(false);
                  p.onConnectors();
                }}
              >
                <span className="check plug" aria-hidden="true" />
                <span>
                  Connectors…
                  <small>Your apps and accounts: Gmail, GitHub, Notion and more</small>
                </span>
              </button>
            </div>
          )}
        </div>

        {active.length > 0 && (
          <div className="active-tools">
            {active.map((k) => (
              <span key={k} className="tool-pill">
                {TOOLSET_INFO[k].label}
              </span>
            ))}
          </div>
        )}

        <input
          ref={fileRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (files.length) p.onFiles(files);
          }}
        />

        <textarea
          value={p.draft}
          placeholder={p.dragging ? 'Drop files to attach them' : 'Message Kodawa AI'}
          rows={1}
          onChange={(e) => p.onDraft(e.target.value)}
          onPaste={(e) => {
            const files = Array.from(e.clipboardData.files);
            if (!files.length) return;
            // A screenshot or a file copied in Explorer attaches; text copied together with an image still pastes as text.
            if (!e.clipboardData.getData('text/plain')) e.preventDefault();
            p.onFiles(files);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Tab' && e.shiftKey) {
              e.preventDefault();
              const i = MODES.findIndex((m) => m.id === p.mode);
              p.onMode(MODES[(i + 1) % MODES.length]?.id ?? 'ask');
              return;
            }
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              // Enter follows the Send button: nothing goes out without keys or text.
              if (!p.canSend) return;
              sentAt.current = Date.now();
              p.onSend();
            }
          }}
        />

        <button
          type="button"
          className={`icon-btn mic${p.voice.listening ? ' on' : ''}${p.voice.speaking ? ' speaking' : ''}`}
          aria-label="Voice"
          aria-pressed={p.voice.listening}
          title="Voice: press, speak, press again to stop (Ctrl+Space here, Ctrl+Alt+Space from any app)"
          onClick={p.voice.onToggle}
        >
          <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
            <rect x="7.25" y="2.75" width="5.5" height="9.5" rx="2.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="M4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>

        {p.busy && p.canSend && (
          <button type="submit" className="send queue" aria-label="Send while it works" title="Send now: the AI reads it at its next step (Enter)">
            <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
              <path d="M10 15.5V4.5M5 9.5l5-5 5 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
        {p.busy ? (
          <button
            type="button"
            className="send stop"
            aria-label="Stop"
            title="Stop"
            onClick={() => {
              // Stop takes Send's place under the pointer: a double-click on Send must not stop the message it sent.
              if (Date.now() - sentAt.current > 600) p.onStop();
            }}
          >
            <span className="stop-square" aria-hidden="true" />
          </button>
        ) : (
          <button type="submit" className="send" aria-label="Send" title="Send (Enter)" disabled={!p.canSend}>
            <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
              <path d="M10 15.5V4.5M5 9.5l5-5 5 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
      </form>

      <div className="composer-bottom">
        {p.projectName && <span className="in-project">in {p.projectName}</span>}
        <Picker
          name="Permissions"
          value={p.mode}
          options={MODES}
          onChange={p.onMode}
          icon={<ModeIcon mode={p.mode} />}
          tone={p.mode === 'full' ? 'warn' : undefined}
          title={`${MODES.find((m) => m.id === p.mode)?.note ?? ''} (Shift+Tab to switch)`}
        />
        {supportsEffort(p.modelId) && (
          <Picker
            name="Effort"
            value={p.effort}
            options={EFFORTS}
            onChange={p.onEffort}
            icon={<EffortIcon level={EFFORTS.findIndex((x) => x.id === p.effort)} />}
          />
        )}
        <ModelMenu models={p.models} value={p.modelId} onChange={p.onModel} />
      </div>
    </div>
  );
}
