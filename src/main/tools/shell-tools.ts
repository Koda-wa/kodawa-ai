import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { maskForModel, maskSecrets } from '@shared/mask';
import type { Tool } from './types';

const MAX_OUT = 30_000;
const DETAIL_MAX = 8_000;
const DEFAULT_TIMEOUT_S = 120;
const MAX_TIMEOUT_S = 3600;
export const PRELUDE = "$ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; $OutputEncoding = [Text.Encoding]::UTF8";
const DECLINED = 'KODAWA-ELEVATION-DECLINED';

export interface ShellResult {
  output: string;
  code: number | null;
  timedOut: boolean;
  declined?: boolean;
}

interface RunOptions {
  cwd: string;
  timeoutMs: number;
  signal: AbortSignal;
}

/** Cleans command output (CRLF, NULs that UTF-16 tools such as sfc print) and keeps the last part. */
export function tidyOutput(raw: string, max = MAX_OUT): string {
  const clean = raw
    .split('\u0000')
    .join('')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return clean.length > max ? `[... ${clean.length - max} earlier characters cut]\n${clean.slice(-max)}` : clean;
}

/** Single-quoted PowerShell string. PowerShell also ends the string at the typographic single quotes, so all of them are doubled. */
export const quote = (s: string) => `'${s.replace(/['\u2018\u2019\u201A\u201B]/g, (c) => c + c)}'`;

/** A path as a PowerShell expression that cannot be broken out of: the text travels as base64. */
export const pathExpr = (s: string) => `([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(s, 'utf8').toString('base64')}')))`;

/** Runs the command with every output stream merged into plain text, so errors read like the console shows them. */
function wrapped(command: string): string {
  return `${PRELUDE}\ntry { & {\n${command}\n} *>&1 | Out-String -Width 250 -Stream } catch { "ERROR: $_" }\nif ($LASTEXITCODE) { exit $LASTEXITCODE }`;
}

export function killTree(pid: number | undefined): void {
  if (pid) spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }).on('error', () => undefined);
}

/** Commands longer than this go through a temp script: Windows caps a command line at 32,767 characters. */
const INLINE_MAX = 8000;

export async function runPowerShell(command: string, o: RunOptions): Promise<ShellResult> {
  if (o.signal.aborted) return { output: '(stopped before it started)', code: null, timedOut: false };
  let script: string | null = null;
  if (command.length > INLINE_MAX) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kodawa-run-'));
    script = path.join(dir, 'run.ps1');
    await fs.writeFile(script, `\uFEFF${wrapped(command)}`, 'utf8');
  }
  try {
    return await new Promise<ShellResult>((resolve, reject) => {
      const args = script
        ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script]
        : ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(wrapped(command), 'utf16le').toString('base64')];
      // No stdin: a program that waits for input fails fast instead of blocking until the timeout.
      const child = spawn('powershell.exe', args, { cwd: o.cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let timedOut = false;
      let settled = false;
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      const add = (s: string) => {
        out += s;
        if (out.length > MAX_OUT * 4) out = out.slice(-MAX_OUT * 2);
      };
      child.stdout.on('data', add);
      child.stderr.on('data', add);
      const finish = (code: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        o.signal.removeEventListener('abort', onAbort);
        resolve({ output: out, code, timedOut });
      };
      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child.pid);
        // A process the command started may keep the pipes open; do not wait for it.
        setTimeout(() => finish(null), 1500);
      }, o.timeoutMs);
      const onAbort = () => {
        killTree(child.pid);
        setTimeout(() => finish(null), 1500);
      };
      o.signal.addEventListener('abort', onAbort, { once: true });
      child.on('error', (e) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        o.signal.removeEventListener('abort', onAbort);
        reject(e);
      });
      // PowerShell has exited; programs it launched (a GUI app, a server) may still hold the output pipes.
      // Give the output a moment to drain, then stop listening instead of waiting for them to exit.
      child.on('exit', (code) => {
        setTimeout(() => {
          child.stdout.destroy();
          child.stderr.destroy();
          finish(code);
        }, 500);
      });
      child.on('close', (code) => finish(code));
    });
  } finally {
    if (script) await fs.rm(path.dirname(script), { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Runs the command as administrator. Windows shows the user a UAC prompt; the elevated
 * process writes its output to a temp file that is read back here. `elevate: false` runs the
 * same script without elevation (used by tests).
 */
export async function runElevated(command: string, o: RunOptions, elevate = true): Promise<ShellResult> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kodawa-admin-'));
  const outFile = path.join(dir, 'out.txt');
  const codeFile = path.join(dir, 'code.txt');
  const script = path.join(dir, 'run.ps1');
  const body = [
    PRELUDE,
    `Set-Location -LiteralPath ${pathExpr(o.cwd)}`,
    `try { & {\n${command}\n} *>&1 | Out-String -Width 250 -Stream | Out-File -LiteralPath ${pathExpr(outFile)} -Encoding utf8 } catch { "ERROR: $_" | Out-File -LiteralPath ${pathExpr(outFile)} -Append -Encoding utf8 }`,
    `$(if ($null -ne $LASTEXITCODE) { [string]$LASTEXITCODE } else { '0' }) | Out-File -LiteralPath ${pathExpr(codeFile)} -Encoding ascii`,
  ].join('\n');
  await fs.writeFile(script, `\uFEFF${body}`, 'utf8');
  const args = `@('-NoProfile','-ExecutionPolicy','Bypass','-File',${quote(`"${script}"`)})`;
  const launcher = elevate
    ? `try { Start-Process -FilePath powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList ${args} -ErrorAction Stop } catch { '${DECLINED}: ' + $_.Exception.Message }`
    : `& powershell.exe -NoProfile -ExecutionPolicy Bypass -File ${quote(script)}`;
  let running = false;
  try {
    const r = await runPowerShell(launcher, o);
    running = r.timedOut;
    if (r.output.includes(DECLINED)) return { output: '', code: null, timedOut: false, declined: true };
    const output = await fs.readFile(outFile, 'utf8').catch(() => '');
    const codeText = (await fs.readFile(codeFile, 'utf8').catch(() => '')).replace(/^\uFEFF/, '').trim();
    // No code file means the command ended the script itself (for example with exit); the code is then unknown.
    return { output: output.replace(/^\uFEFF/, ''), code: r.timedOut || !codeText ? null : Number(codeText), timedOut: r.timedOut };
  } finally {
    // A timed-out elevated process may still be writing; leave its folder alone then.
    if (!running) await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function shellTools(ask: () => boolean): Tool[] {
  return [
    {
      name: 'shell_run',
      title: 'Run a command',
      description:
        "Run Windows PowerShell on the user's PC and get what it prints (last 30,000 characters). Starts in the chat's working folder, " +
        'or the user home folder. Use it for anything a terminal can do: diagnostics, installs, builds, git, scripts, settings, ' +
        'opening apps and files. Set admin to true for commands that need administrator rights (DISM, sfc, chkdsk, services, drivers); ' +
        'Windows then shows the user a UAC prompt. Long jobs: raise timeoutSec. Start GUI apps and servers with Start-Process ' +
        '(they keep running; the command returns at once). Commands get no keyboard input, so pass answers as arguments (-y, -Force).',
      inputSchema: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'PowerShell code to run.' },
          admin: { type: 'boolean', description: 'Run as administrator (the user sees a UAC prompt).' },
          timeoutSec: { type: 'number', description: `Stop after this many seconds (default ${DEFAULT_TIMEOUT_S}, max ${MAX_TIMEOUT_S}).` },
        },
        required: ['command'],
        additionalProperties: false,
      },
      group: 'shell',
      needsApproval: () => ask(),
      summarize: (i) => `${i.admin ? 'As admin: ' : ''}${String(i.command ?? '').replace(/\s+/g, ' ').slice(0, 160)}`,
      run: async (i, ctx) => {
        const command = String(i.command ?? '').trim();
        if (!command) return { text: 'The command was empty.', isError: true };
        const seconds = Math.min(MAX_TIMEOUT_S, Math.max(1, Number(i.timeoutSec) || DEFAULT_TIMEOUT_S));
        const cwd = ctx.workdir && existsSync(ctx.workdir) ? ctx.workdir : os.homedir();
        const opts = { cwd, timeoutMs: seconds * 1000, signal: ctx.signal };
        const r = i.admin === true ? await runElevated(command, opts) : await runPowerShell(command, opts);
        if (r.declined) return { text: 'The user declined the Windows administrator (UAC) prompt, so the command did not run.', isError: true };
        const output = maskSecrets(maskForModel(tidyOutput(r.output)));
        const status = r.timedOut ? `Stopped after ${seconds} s (timeout).` : `Exit code ${r.code ?? 'unknown'}.`;
        return {
          text: `${output || '(no output)'}\n\n[${status}]`,
          isError: r.timedOut,
          detail: `${output.slice(-DETAIL_MAX) || '(no output)'}\n\n${status}`,
        };
      },
    },
  ];
}
