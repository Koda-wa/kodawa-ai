import { useId, useState } from 'react';
import type { FilePart, MessagePart, ToolPart } from '@shared/ipc-types';
import { formatBytes } from '@shared/attachments';
import { visiblePart } from '@shared/speech';
import { Markdown } from './Markdown';

/** This many steps in a row or more fold into one line that opens on click; one or two stay as they are. */
export const FOLD_FROM = 3;

export type Run =
  | { kind: 'text'; key: string; text: string }
  | { kind: 'tools'; key: string; parts: ToolPart[] }
  | { kind: 'images'; key: string; srcs: string[] }
  | { kind: 'files'; key: string; files: FilePart[] };

/** Splits an answer into its text and runs of consecutive tool steps. Blank text between steps does not break a run. */
export function runsOf(parts: MessagePart[], live: boolean): Run[] {
  const out: Run[] = [];
  parts.forEach((p, i) => {
    if (p.type === 'text') {
      if (visiblePart(p.text).trim()) out.push({ kind: 'text', key: `t${i}`, text: p.text });
      return;
    }
    const last = out[out.length - 1];
    if (p.type === 'image') {
      if (last?.kind === 'images') last.srcs.push(p.src);
      else out.push({ kind: 'images', key: `i${i}`, srcs: [p.src] });
      return;
    }
    if (p.type === 'file') {
      if (last?.kind === 'files') last.files.push(p);
      else out.push({ kind: 'files', key: `f${i}`, files: [p] });
      return;
    }
    // The plan shows as its own list under the answer, so its update cards would only repeat it.
    if (p.name === 'plan_update') return;
    const part = live ? p : settled(p);
    if (last?.kind === 'tools') last.parts.push(part);
    else out.push({ kind: 'tools', key: p.toolUseId || `s${i}`, parts: [part] });
  });
  return out;
}

const KINDS: ReadonlyArray<{ test: (name: string) => boolean; one: string; many: string }> = [
  { test: (n) => n === 'shell_run' || n === 'terminal_read', one: 'command', many: 'commands' },
  { test: (n) => n === 'files_read', one: 'file read', many: 'files read' },
  { test: (n) => n === 'files_write' || n === 'files_edit', one: 'file change', many: 'file changes' },
  { test: (n) => n === 'files_search' || n === 'files_list', one: 'search', many: 'searches' },
  { test: (n) => n.startsWith('browser_'), one: 'browser step', many: 'browser steps' },
  { test: (n) => n.startsWith('zen_'), one: 'Zen step', many: 'Zen steps' },
  { test: (n) => n.startsWith('desktop_'), one: 'desktop step', many: 'desktop steps' },
  { test: (n) => n === 'agents_run', one: 'helper', many: 'helpers' },
];
const OTHER = { one: 'other step', many: 'other steps' };

/** What a folded run did, most frequent first: "9 commands, 3 files read, 1 search". */
export function kindSummary(parts: ToolPart[]): string {
  const counts = new Map<string, { n: number; one: string; many: string }>();
  for (const p of parts) {
    const kind = KINDS.find((k) => k.test(p.name)) ?? OTHER;
    const c = counts.get(kind.one) ?? { n: 0, one: kind.one, many: kind.many };
    c.n++;
    counts.set(kind.one, c);
  }
  return [...counts.values()]
    .sort((a, b) => b.n - a.n)
    .map((c) => `${c.n} ${c.n === 1 ? c.one : c.many}`)
    .join(', ');
}

/** `live` is true only for the answer being built; saved history never shows Allow buttons or "working". */
export function Parts({ parts, live = false }: { parts: MessagePart[]; live?: boolean }) {
  return (
    <>
      {runsOf(parts, live).map((r) => {
        if (r.kind === 'text') return <Markdown key={r.key} text={visiblePart(r.text)} />;
        if (r.kind === 'files') {
          return (
            <div key={r.key} className="msg-files">
              {r.files.map((f, i) => (
                <FileChip key={`${f.path}-${i}`} name={f.name} size={f.size} path={f.path} />
              ))}
            </div>
          );
        }
        if (r.kind === 'images') {
          return (
            <div key={r.key} className="msg-images">
              {r.srcs.map((src, i) => (
                <img key={`${src}-${i}`} src={src} alt={r.srcs.length === 1 ? 'Attached image' : `Attached image ${i + 1}`} loading="lazy" />
              ))}
            </div>
          );
        }
        if (r.parts.length < FOLD_FROM) return r.parts.map((p, i) => <ToolCard key={p.toolUseId || `${r.key}-${i}`} part={p} />);
        return <ToolGroup key={r.key} parts={r.parts} />;
      })}
    </>
  );
}

/** The short label of a file: its extension, as people know it ("MP4", "PDF"). */
export function fileBadge(name: string): string {
  const ext = name.includes('.') ? (name.split('.').pop() ?? '') : '';
  return ext && ext.length <= 4 ? ext.toUpperCase() : 'FILE';
}

/** An attached file in a message: a click shows it in its folder (it never runs it). */
export function FileChip({ name, size, path }: { name: string; size: number; path: string }) {
  return (
    <button
      type="button"
      className="msg-file"
      title={path ? `${path}\nClick to show it in its folder` : name}
      disabled={!path}
      onClick={() => void window.kodawa.invoke('files:reveal', path)}
    >
      <span className="file-badge" aria-hidden="true">
        {fileBadge(name)}
      </span>
      <span className="file-text">
        <span className="file-name">{name}</span>
        <span className="file-size">{formatBytes(size)}</span>
      </span>
    </button>
  );
}

function settled(part: ToolPart): ToolPart {
  return part.status === 'waiting' || part.status === 'running' ? { ...part, status: 'error', error: part.error ?? 'Stopped' } : part;
}

/** A folded run of steps. A step that waits for Allow or is still running stays in view while the rest is folded. */
function ToolGroup({ parts }: { parts: ToolPart[] }) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const active = parts.filter((p) => p.status === 'waiting' || p.status === 'running');
  const failed = parts.filter((p) => p.status === 'error').length;
  const shown = open ? parts : active;
  return (
    <div className={`tool-group${open ? ' open' : ''}`}>
      <button type="button" className="tool-group-head" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((v) => !v)}>
        <span className="tool-group-chev" aria-hidden="true" />
        <span className="tool-group-count">{parts.length} steps</span>
        <span className="tool-group-kinds">{kindSummary(parts)}</span>
        {failed > 0 && <span className="tool-group-failed">{failed} failed</span>}
      </button>
      <div className="tool-group-body" id={bodyId} hidden={shown.length === 0}>
        {shown.map((p, i) => (
          <ToolCard key={p.toolUseId || i} part={p} />
        ))}
      </div>
    </div>
  );
}

/** ask_user: the question with a button per option and a box for an own answer; once answered, one quiet line. */
function QuestionCard({ part }: { part: ToolPart }) {
  const ask = part.ask!;
  const [picked, setPicked] = useState<string[]>([]);
  const [own, setOwn] = useState('');
  const send = (answer: string) => {
    if (answer.trim()) void window.kodawa.invoke('chat:answer', { toolUseId: part.toolUseId, answer: answer.trim() });
  };
  if (part.status !== 'waiting') {
    return (
      <div className={`tool question ${part.status}`}>
        <span className="question-asked">{ask.question}</span>
        <span className="question-given">{part.detail ? part.detail : part.status === 'error' ? 'Not answered' : 'Answered'}</span>
      </div>
    );
  }
  return (
    <div className="tool question waiting" role="group" aria-label={ask.question}>
      <p className="question-text">{ask.question}</p>
      <div className="question-options">
        {ask.options.map((o) => (
          <button
            key={o.label}
            type="button"
            className={`question-option${picked.includes(o.label) ? ' on' : ''}`}
            aria-pressed={ask.multi ? picked.includes(o.label) : undefined}
            onClick={() => (ask.multi ? setPicked((p) => (p.includes(o.label) ? p.filter((x) => x !== o.label) : [...p, o.label])) : send(o.label))}
          >
            <span className="question-label">{o.label}</span>
            {o.description && <span className="question-desc">{o.description}</span>}
          </button>
        ))}
      </div>
      {ask.multi && (
        <button type="button" className="small question-done" disabled={!picked.length} onClick={() => send(picked.join(', '))}>
          {picked.length ? `Go with ${picked.length} selected` : 'Pick one or more'}
        </button>
      )}
      <form
        className="question-own"
        onSubmit={(e) => {
          e.preventDefault();
          send(own);
        }}
      >
        <input value={own} onChange={(e) => setOwn(e.target.value)} placeholder="Or type your own answer" aria-label="Your own answer" />
        <button type="submit" className="ghost small" disabled={!own.trim()}>
          Answer
        </button>
      </form>
    </div>
  );
}

function ToolCard({ part }: { part: ToolPart }) {
  if (part.ask) return <QuestionCard part={part} />;
  return (
    <div className={`tool ${part.status}`}>
      <div className="tool-line">
        <span className="tool-dot" aria-hidden="true" />
        <span className="tool-summary">{part.summary}</span>
        {part.status === 'running' && <span className="muted small">working…</span>}
      </div>
      {part.status === 'waiting' && part.detail && <pre className="approve-detail">{part.detail}</pre>}
      {part.status === 'waiting' && (
        <div className="approve">
          <span className="muted small">{part.name === 'shell_run' ? 'Run this command on your PC?' : 'Allow this action on your PC?'}</span>
          <button type="button" onClick={() => void window.kodawa.invoke('chat:approve', { toolUseId: part.toolUseId, allow: true })}>
            Allow
          </button>
          <button type="button" className="ghost" onClick={() => void window.kodawa.invoke('chat:approve', { toolUseId: part.toolUseId, allow: false })}>
            Deny
          </button>
        </div>
      )}
      {part.error && <p className="tool-error">{part.error}</p>}
      {part.detail && !part.error && (
        <details className="tool-detail">
          <summary>Output</summary>
          <pre>{part.detail}</pre>
        </details>
      )}
      {part.images && part.images.length > 0 && (
        <div className="tool-images">
          {part.images.map((src) => (
            <img key={src} src={src} alt={part.summary} loading="lazy" />
          ))}
        </div>
      )}
    </div>
  );
}
