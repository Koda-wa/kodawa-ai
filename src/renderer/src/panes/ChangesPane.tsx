import { useEffect, useMemo, useState } from 'react';
import type { ChangedFile, FileChangeDetail } from '@shared/ipc-types';
import { diffLines, toHunks, type DiffHunk } from '@shared/diff';
import { IconChevron, IconExternal, IconFolder, IconRevert } from '../icons';
import { Empty } from './Empty';
import { changeTotals, num } from './data';

const MAX_SHOWN_LINES = 3000;
const BROKEN_NOTE = 'Part of this diff may come from changes made outside the file tools: a command the AI ran, another app or you.';
const UNRESTORABLE_NOTE = 'The AI wrote this file, but it is not UTF-8 text or is too large, so no diff or revert is available.';
const STALE_NOTE = "The AI's latest write to this file is not shown: it is not UTF-8 text or is too large."

function splitPath(p: string): { name: string; dir: string } {
  const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  return { name: p.slice(i + 1), dir: p.slice(0, i) };
}

/** The hunks cut down to the first `max` lines. */
function limit(hunks: DiffHunk[], max: number): { shown: DiffHunk[]; cut: boolean } {
  const shown: DiffHunk[] = [];
  let left = max;
  for (const h of hunks) {
    if (left <= 0) return { shown, cut: true };
    shown.push({ ...h, lines: h.lines.slice(0, left) });
    left -= h.lines.length;
  }
  return { shown, cut: left < 0 };
}

function Diff({ hunks }: { hunks: DiffHunk[] }) {
  const { shown, cut } = limit(hunks, MAX_SHOWN_LINES);
  return (
    <div className="diff" role="table" aria-label="Changes">
      {shown.map((h, i) => {
        return (
          <div key={i} className="diff-hunk">
            <div className="diff-hunk-head">Line {h.newStart || h.oldStart || 1}</div>
            {h.lines.map((l, j) => (
              <div key={j} className={`diff-line ${l.type}`} role="row">
                <span className="diff-no">{l.a ?? ''}</span>
                <span className="diff-no">{l.b ?? ''}</span>
                <span className="diff-sign">{l.type === 'add' ? '+' : l.type === 'del' ? '−' : ''}</span>
                <span className="diff-text">{l.text || ' '}</span>
              </div>
            ))}
          </div>
        );
      })}
      {cut && <p className="muted small diff-cut">Only the first {num(MAX_SHOWN_LINES)} lines are shown. Open the file to see the rest.</p>}
    </div>
  );
}

function FileChange({ chatId, file, rev, open, onToggle }: { chatId: string; file: ChangedFile; rev: number; open: boolean; onToggle: () => void }) {
  const [detail, setDetail] = useState<{ key: string; d: FileChangeDetail } | null>(null);
  const [confirm, setConfirm] = useState('');
  const [note, setNote] = useState('');
  const key = `${file.path}#${rev}`;

  useEffect(() => {
    if (!open) return;
    let alive = true;
    void window.kodawa
      .invoke('changes:file', { chatId, path: file.path })
      .then((d) => alive && setDetail({ key, d }))
      .catch((e: Error) => alive && setNote(e.message));
    return () => {
      alive = false;
    };
  }, [open, chatId, file.path, key]);

  const d = detail?.key === key ? detail.d : null;
  const hunks = useMemo(() => (d ? toHunks(diffLines(d.before ?? '', d.after)) : []), [d]);
  const { name, dir } = splitPath(file.path);

  async function revert(force: boolean) {
    try {
      const r = await window.kodawa.invoke('changes:revert', { chatId, path: file.path, force });
      // A file that cannot be restored has nothing to confirm.
      if (!r.ok && file.unrestorable) setNote(r.message);
      else if (!r.ok) setConfirm(r.message);
      else {
        setConfirm('');
        setNote(r.message);
      }
    } catch (e) {
      setConfirm('');
      setNote((e as Error).message);
    }
  }

  return (
    <li className={`change${open ? ' open' : ''}`}>
      <button type="button" className="change-row" aria-expanded={open} onClick={onToggle} title={file.path}>
        <IconChevron open={open} size={14} />
        <span className="change-name">{name}</span>
        <span className="change-badges">
          {file.created && <span className="change-new">new</span>}
          {file.broken && !file.unrestorable && (
            <span className="change-new" title={BROKEN_NOTE}>
              edited elsewhere
            </span>
          )}
          {file.stale && !file.unrestorable && (
            <span className="change-new" title={STALE_NOTE}>
              latest write not shown
            </span>
          )}
          {file.unrestorable && (
            <span className="change-new" title={UNRESTORABLE_NOTE}>
              no diff
            </span>
          )}
        </span>
        <span className="change-dir">{`\u200e${dir}\u200e`}</span>
        <span className="change-count">
          <span className="plus">+{num(file.added)}</span> <span className="minus">−{num(file.removed)}</span>
        </span>
      </button>
      {open && (
        <div className="change-body">
          <div className="change-tools">
            <button
              type="button"
              className="ghost small"
              onClick={() => void window.kodawa.invoke('files:open', file.path).catch((e: Error) => setNote(e.message))}
            >
              <IconExternal size={14} /> Open
            </button>
            <button type="button" className="ghost small" onClick={() => void window.kodawa.invoke('files:reveal', file.path)}>
              <IconFolder size={14} /> Show in folder
            </button>
            {!file.unrestorable && (
              <button type="button" className="ghost small danger-text" onClick={() => void revert(false)}>
                <IconRevert size={14} /> Revert
              </button>
            )}
          </div>
          {confirm && (
            <div className="change-confirm" role="alert">
              <p>{confirm}</p>
              <div>
                <button type="button" className="small" onClick={() => void revert(true)}>
                  Revert anyway
                </button>
                <button type="button" className="ghost small" onClick={() => setConfirm('')}>
                  Cancel
                </button>
              </div>
            </div>
          )}
          {note && <p className="muted small">{note}</p>}
          {d && !d.unrestorable && !d.stale && d.current !== d.after && (
            <p className="muted small">The file has changed since the AI's last write; this shows what the AI did.</p>
          )}
          {!file.unrestorable && (d?.stale ?? file.stale) && <p className="muted small">{STALE_NOTE}</p>}
          {file.unrestorable && <p className="muted small">{UNRESTORABLE_NOTE}</p>}
          {!file.unrestorable && (d?.broken ?? file.broken) && <p className="muted small">{BROKEN_NOTE}</p>}
          {file.unrestorable ? null : d ? hunks.length ? <Diff hunks={hunks} /> : <p className="muted small">No differences left.</p> : !note && <p className="muted small">Loading…</p>}
        </div>
      )}
    </li>
  );
}

export function ChangesPane({ chatId, changes, rev }: { chatId: string | null; changes: ChangedFile[]; rev: number }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!chatId) return <Empty title="No chat open">Open a chat to see the files the AI changed in it.</Empty>;
  if (!changes.length) {
    return <Empty title="No changes yet">Files the AI writes or edits in this chat show up here, with a diff you can review and revert.</Empty>;
  }
  const t = changeTotals(changes);
  return (
    <div className="pane-scroll">
      <p className="pane-summary">
        {changes.length} file{changes.length === 1 ? '' : 's'} · <span className="plus">+{num(t.added)}</span> <span className="minus">−{num(t.removed)}</span>
      </p>
      <ul className="change-list">
        {changes.map((c) => (
          <FileChange key={c.path} chatId={chatId} file={c} rev={rev} open={open === c.path} onToggle={() => setOpen(open === c.path ? null : c.path)} />
        ))}
      </ul>
      <p className="muted small pane-foot">Only changes made with the file tools are tracked; files changed by commands are not.</p>
    </div>
  );
}
