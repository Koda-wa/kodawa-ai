import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import os from 'node:os';
import type { TerminalLine, TerminalState } from '@shared/ipc-types';
import { maskForModel } from '@shared/mask';
import { killTree, pathExpr, PRELUDE, quote } from '../tools/shell-tools';
import type { Tool } from '../tools/types';
import { emitTerminal } from './events';

/** The user's own PowerShell in the Terminal pane. Each command runs in a fresh process in the current folder. */
const MAX_LINES = 3000;
const MAX_COMMAND = 8000;

const term = {
  cwd: os.homedir(),
  /** Nothing ran yet, so the folder may still follow the chat's project. */
  fresh: true,
  child: null as ChildProcess | null,
  command: null as string | null,
  lines: [] as TerminalLine[],
};
let pending: TerminalLine[] = [];
let flushTimer: NodeJS.Timeout | null = null;

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

function flush(): void {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  const lines = pending;
  pending = [];
  if (lines.length) emitTerminal({ type: 'lines', lines });
}

function push(kind: TerminalLine['kind'], text: string, cwd?: string): void {
  const line: TerminalLine = cwd ? { kind, text, cwd } : { kind, text };
  term.lines.push(line);
  if (term.lines.length > MAX_LINES) term.lines.splice(0, term.lines.length - MAX_LINES);
  pending.push(line);
  // Output is sent in small batches, not one message per line.
  flushTimer ??= setTimeout(flush, 40);
}

function sendState(): void {
  flush();
  emitTerminal({ type: 'state', cwd: term.cwd, running: !!term.child, command: term.command });
}

export function terminalState(startIn: string | null): TerminalState {
  // Lines still waiting for their batch are in the snapshot, so send them first; the pane would otherwise show them twice.
  flush();
  if (term.fresh && startIn && isDir(startIn)) term.cwd = startIn;
  return { cwd: term.cwd, running: !!term.child, command: term.command, lines: [...term.lines] };
}

export function clearTerminal(): void {
  term.lines = [];
  pending = [];
  emitTerminal({ type: 'clear' });
}

export function stopTerminal(): void {
  if (!term.child) return;
  killTree(term.child.pid);
  push('info', 'Stopped.');
}

/** Splits a stream into lines. A CR at the end of a chunk waits for the next chunk, so a CRLF cut in two gives one break. */
export function createLineReader(onLine: (line: string) => void): { data(chunk: string): void; end(): void } {
  let rest = '';
  return {
    data(chunk: string) {
      let s = rest + chunk;
      let hold = '';
      if (s.endsWith('\r')) {
        hold = '\r';
        s = s.slice(0, -1);
      }
      const parts = s.replace(/\r\n?/g, '\n').split('\n');
      rest = (parts.pop() ?? '') + hold;
      for (const line of parts) onLine(line.split('\u0000').join(''));
    },
    end() {
      const last = rest.replace(/\r$/, '').split('\u0000').join('');
      rest = '';
      if (last) onLine(last);
    },
  };
}

export function runInTerminal(input: string): void {
  const command = input.trim();
  if (!command) return;
  if (term.child) throw new Error('A command is still running. Stop it first.');
  term.fresh = false;
  push('cmd', command, term.cwd);
  if (/^(cls|clear|clear-host)$/i.test(command)) {
    clearTerminal();
    return;
  }
  if (command.length > MAX_COMMAND) {
    push('err', `Commands here can be up to ${MAX_COMMAND} characters.`);
    return;
  }
  if (!isDir(term.cwd)) term.cwd = os.homedir();
  // The folder the command ends in is printed after a marker line, so cd carries over to the next command.
  const marker = `__kodawa_cwd_${randomUUID().slice(0, 8)}__`;
  const script = [
    PRELUDE,
    `Set-Location -LiteralPath ${pathExpr(term.cwd)}`,
    `try { & {\n${command}\n} *>&1 | Out-String -Width 200 -Stream } catch { "ERROR: $_" } finally { [Console]::Out.WriteLine(${quote(marker)} + (Get-Location).ProviderPath) }`,
    'if ($LASTEXITCODE) { exit $LASTEXITCODE }',
  ].join('\n');
  const child = spawn(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { cwd: term.cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  term.child = child;
  term.command = command;
  sendState();
  const reader = (kind: 'out' | 'err') =>
    createLineReader((line) => {
      if (kind === 'out' && line.startsWith(marker)) {
        const dir = line.slice(marker.length).trim();
        if (dir && isDir(dir)) term.cwd = dir;
      } else push(kind, line);
    });
  const out = reader('out');
  const err = reader('err');
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (c: string) => out.data(c));
  child.stderr.on('data', (c: string) => err.data(c));
  let done = false;
  const finish = (code: number | null) => {
    if (done) return;
    done = true;
    out.end();
    err.end();
    if (code) push('info', `Exit code ${code}`);
    term.child = null;
    term.command = null;
    sendState();
  };
  child.on('error', (e) => {
    push('err', e.message);
    finish(null);
  });
  // A program the command started may keep the pipes open after PowerShell exits; stop waiting for it.
  child.on('exit', (code) =>
    setTimeout(() => {
      child.stdout.destroy();
      child.stderr.destroy();
      finish(code);
    }, 300),
  );
  child.on('close', (code) => finish(code));
}

/** Stops a running command when the app quits. */
export function stopTerminalOnQuit(): void {
  if (term.child) killTree(term.child.pid);
}

/** terminal_read: lets the AI see what the user ran in the Terminal pane. */
export function terminalTools(): Tool[] {
  return [
    {
      name: 'terminal_read',
      title: 'Read the terminal',
      description:
        "Read the user's Terminal pane in this app: the commands they ran there and what they printed. Use it when the user " +
        'refers to something they ran or an error they saw in the terminal. It shows text only and runs nothing.',
      inputSchema: {
        type: 'object',
        properties: { lines: { type: 'number', description: 'How many of the last lines to read (default 150, at most 1000).' } },
        additionalProperties: false,
      },
      summarize: () => 'Read the terminal',
      run: async (i) => {
        const n = Math.min(1000, Math.max(1, Math.round(Number(i.lines) || 150)));
        const shown = term.lines.slice(-n).map((l) => (l.kind === 'cmd' ? `PS ${l.cwd ?? ''}> ${l.text}` : l.text));
        const head = `Folder: ${term.cwd}${term.command ? `\nRunning: ${term.command}` : ''}`;
        return { text: maskForModel(`${head}\n\n${shown.join('\n') || '(the terminal is empty)'}`) };
      },
    },
  ];
}
