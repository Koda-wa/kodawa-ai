import { useEffect, useMemo, useState } from 'react';
import type { MemoryEntry } from '@shared/ipc-types';
import { timeAgo, useNow } from '../time';
import { Group, useSettings } from './ui';

function MemoryItem({ m, now, onSaved }: { m: MemoryEntry; now: number; onSaved: () => Promise<void> }) {
  const { busy, run } = useSettings();
  const [edit, setEdit] = useState<string | null>(null);
  return (
    <li className="memory">
      <div className="memory-head">
        <span className="memory-key">{m.key}</span>
        <span className="set-desc">{timeAgo(m.updatedAt, now)}</span>
        <span className="memory-actions">
          {edit === null && (
            <button type="button" className="ghost small" onClick={() => setEdit(m.value)}>
              Edit
            </button>
          )}
          <button
            type="button"
            className="ghost small danger-text"
            aria-label={`Forget ${m.key}`}
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await window.kodawa.invoke('memories:delete', m.key);
                await onSaved();
              })
            }
          >
            Forget
          </button>
        </span>
      </div>
      {edit === null ? (
        <p className="memory-value">{m.value}</p>
      ) : (
        <div className="memory-edit">
          <textarea aria-label={`Edit ${m.key}`} value={edit} rows={Math.min(10, Math.max(3, Math.ceil(edit.length / 90)))} onChange={(e) => setEdit(e.target.value)} />
          <div className="set-actions">
            <button
              type="button"
              className="small"
              disabled={busy || !edit.trim()}
              onClick={() =>
                void run(async () => {
                  await window.kodawa.invoke('memories:save', { key: m.key, value: edit.trim() });
                  setEdit(null);
                  await onSaved();
                })
              }
            >
              Save
            </button>
            <button type="button" className="ghost small" onClick={() => setEdit(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

export function MemorySection() {
  const { busy, run } = useSettings();
  const now = useNow();
  const [memories, setMemories] = useState<MemoryEntry[]>([]);
  const [q, setQ] = useState('');
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');

  const reload = async () => setMemories(await window.kodawa.invoke('memories:list', undefined));
  useEffect(() => {
    let alive = true;
    void window.kodawa.invoke('memories:list', undefined).then((m) => alive && setMemories(m));
    return () => {
      alive = false;
    };
  }, []);

  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return memories.filter((m) => words.every((w) => `${m.key} ${m.value}`.toLowerCase().includes(w)));
  }, [memories, q]);
  const chars = memories.reduce((n, m) => n + m.key.length + m.value.length, 0);

  return (
    <>
      <Group
        title={`Memory (${memories.length})`}
        desc={`Facts the AI keeps about you, added to every chat (${Math.round(chars / 100) / 10}k characters). It saves new ones itself when you tell it something worth keeping.`}
        actions={
          <button type="button" className="ghost small" disabled={busy || !memories.length} onClick={() => void run(async () => {
            const r = await window.kodawa.invoke('memories:export', undefined);
            return { ok: true, message: `Saved to ${r.file}.` };
          })}>
            Export
          </button>
        }
      >
        <input className="set-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search memories" aria-label="Search memories" />
        <ul className="memories">
          {shown.map((m) => (
            <MemoryItem key={m.key} m={m} now={now} onSaved={reload} />
          ))}
          {!shown.length && <li className="set-empty">{memories.length ? 'No match.' : 'Nothing saved yet.'}</li>}
        </ul>
      </Group>

      <Group title="Add a memory">
        <form
          className="set-form two"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await window.kodawa.invoke('memories:save', { key, value });
              setKey('');
              setValue('');
              await reload();
              return { ok: true, message: `Saved “${key}”.` };
            });
          }}
        >
          <label>
            Name
            <input value={key} onChange={(e) => setKey(e.target.value)} placeholder="jee_plan" spellCheck={false} />
          </label>
          <label className="wide">
            What to remember
            <textarea value={value} onChange={(e) => setValue(e.target.value)} rows={3} placeholder="Prefers short answers with one example." />
          </label>
          <button type="submit" className="small" disabled={busy || !key.trim() || !value.trim()}>
            Save memory
          </button>
        </form>
      </Group>

      <Group title="Bring in memories">
        <div className="set-actions">
          <button
            type="button"
            className="ghost small"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const r = await window.kodawa.invoke('memories:importProfiles', undefined);
                await reload();
                const kept = r.skippedDeleted + r.skippedEdited;
                return {
                  ok: true,
                  message: `${r.added} new and ${r.updated} updated notes from Claude and Antigravity.${kept ? ` ${kept} left as you had them.` : ''}`,
                };
              })
            }
          >
            Import Claude and Antigravity profile
          </button>
          <button
            type="button"
            className="ghost small"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const r = await window.kodawa.invoke('memories:importLibreChat', undefined);
                await reload();
                return r;
              })
            }
          >
            Import LibreChat memories
          </button>
        </div>
      </Group>
    </>
  );
}
