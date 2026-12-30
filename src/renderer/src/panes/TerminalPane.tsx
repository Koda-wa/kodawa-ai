import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { TerminalLine } from '@shared/ipc-types';
import { IconStop } from '../icons';

const HISTORY_KEY = 'kodawa.terminalHistory';
const MAX_HISTORY = 100;

function loadHistory(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** "C:\Users\alex\Desktop\Projects" -> "~\Desktop\Projects" when it is under the home folder. */
function shortDir(dir: string, home: string | null): string {
  if (home && dir.toLowerCase().startsWith(home.toLowerCase())) return `~${dir.slice(home.length)}`;
  return dir;
}

/** The last two folders of a long path, for the input line. */
function tailDir(dir: string): string {
  const parts = dir.split('\\').filter(Boolean);
  return parts.length > 3 ? `…\\${parts.slice(-2).join('\\')}` : dir;
}

export function TerminalPane({ startIn, focusKey }: { startIn: string | null; focusKey: number }) {
  const [lines, setLines] = useState<TerminalLine[]>([]);
  const [cwd, setCwd] = useState('');
  const [running, setRunning] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  const [home, setHome] = useState<string | null>(null);
  const history = useRef<string[]>(loadHistory());
  const at = useRef(-1);
  /** What was typed before the user started browsing history. */
  const draft = useRef('');
  const outRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    let alive = true;
    void window.kodawa.invoke('terminal:state', startIn).then((s) => {
      if (!alive) return;
      setLines(s.lines);
      setCwd(s.cwd);
      setRunning(s.running ? s.command : null);
    });
    void window.kodawa.invoke('files:root', null).then((h) => alive && setHome(h));
    const off = window.kodawa.onTerminalEvent((e) => {
      if (e.type === 'lines') setLines((l) => [...l, ...e.lines].slice(-3000));
      else if (e.type === 'clear') setLines([]);
      else {
        setCwd(e.cwd);
        setRunning(e.running ? e.command : null);
      }
    });
    return () => {
      alive = false;
      off();
    };
  }, [startIn]);

  useEffect(() => {
    inputRef.current?.focus();
  }, [focusKey]);

  // Follow new output unless the user scrolled up to read.
  useLayoutEffect(() => {
    const el = outRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lines]);

  async function run() {
    const command = input.trim();
    if (!command || running) return;
    setError('');
    setInput('');
    at.current = -1;
    draft.current = '';
    history.current = [command, ...history.current.filter((h) => h !== command)].slice(0, MAX_HISTORY);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history.current));
    stick.current = true;
    try {
      await window.kodawa.invoke('terminal:run', command);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function onKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault();
      void run();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const h = history.current;
      const next = e.key === 'ArrowUp' ? Math.min(h.length - 1, at.current + 1) : Math.max(-1, at.current - 1);
      if (next === at.current) return;
      if (at.current < 0) draft.current = input;
      at.current = next;
      setInput(next < 0 ? draft.current : (h[next] ?? ''));
    } else if (e.code === 'KeyC' && e.ctrlKey && !e.altKey && !e.metaKey && running && !window.getSelection()?.toString()) {
      e.preventDefault();
      void window.kodawa.invoke('terminal:stop', undefined);
    } else if (e.code === 'KeyL' && e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      void window.kodawa.invoke('terminal:clear', undefined);
    }
  }

  const prompt = `PS ${tailDir(shortDir(cwd, home))}>`;
  return (
    <div className="terminal-pane" onClick={() => !window.getSelection()?.toString() && inputRef.current?.focus()}>
      <div
        className="terminal-out"
        ref={outRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {!lines.length && (
          <p className="terminal-hint">
            PowerShell on this PC. Each command runs in the folder shown below; cd moves it. Up and Down bring back earlier commands.
          </p>
        )}
        {lines.map((l, i) =>
          l.kind === 'cmd' ? (
            <div key={i} className="t-line cmd">
              <span className="t-prompt">PS {shortDir(l.cwd ?? '', home)}&gt;</span> {l.text}
            </div>
          ) : (
            <div key={i} className={`t-line ${l.kind}`}>
              {l.text || ' '}
            </div>
          ),
        )}
      </div>
      {error && <p className="error small terminal-error">{error}</p>}
      <div className={`terminal-in${running ? ' busy' : ''}`}>
        <span className="t-prompt" title={cwd}>
          {running ? 'Running…' : prompt}
        </span>
        <input
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKey}
          spellCheck={false}
          autoComplete="off"
          aria-label="Terminal command"
          placeholder={running ? `${running} (Ctrl+C stops it)` : 'Type a command'}
        />
        {running && (
          <button
            type="button"
            className="icon-btn"
            title="Stop (Ctrl+C)"
            aria-label="Stop the command"
            onClick={() => void window.kodawa.invoke('terminal:stop', undefined)}
          >
            <IconStop size={14} />
          </button>
        )}
        <button type="button" className="ghost small" title="Clear (Ctrl+L)" onClick={() => void window.kodawa.invoke('terminal:clear', undefined)}>
          Clear
        </button>
      </div>
    </div>
  );
}
