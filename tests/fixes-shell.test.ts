import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { TerminalEvent } from '../src/shared/ipc-types';

vi.mock('electron', () => ({ app: { getPath: () => '' } }));
vi.mock('../src/main/bedrock/clients', () => ({ runtimeClient: () => ({}) }));

import { setPaneSinks } from '../src/main/panes/events';
import { openMode } from '../src/main/panes/files';
import { clearTerminal, createLineReader, runInTerminal, stopTerminal, terminalState } from '../src/main/panes/terminal';
import { resolvePath } from '../src/main/tools/files-tools';
import { pathExpr, quote } from '../src/main/tools/shell-tools';

describe('PowerShell quoting', () => {
  it('doubles ASCII and typographic single quotes', () => {
    expect(quote("a'b")).toBe("'a''b'");
    for (const q of ['\u2018', '\u2019', '\u201A', '\u201B']) expect(quote(`x${q}; y`)).toBe(`'x${q}${q}; y'`);
  });

  it('carries a path as base64 text that holds no quote', () => {
    const p = 'C:\\Users\\me\\inv\u2019oice\'; iex x; #';
    const expr = pathExpr(p);
    const b64 = /FromBase64String\('([^']*)'\)/.exec(expr)?.[1] ?? '';
    expect(Buffer.from(b64, 'base64').toString('utf8')).toBe(p);
  });
});

describe('resolvePath network paths', () => {
  it.each(['\\\\host\\share\\a.txt', '//host/share/a.txt', '/\\host\\share\\a.txt', '\\/host/share/a.txt', '\\\\?\\UNC\\host\\share\\a.txt', '\\\\.\\C:\\x'])(
    'rejects %s',
    (p) => expect(() => resolvePath('C:\\work', p)).toThrow(/UNC/),
  );

  it('still accepts local paths', () => {
    expect(resolvePath('C:\\work', 'C:/work/a.txt').toLowerCase()).toBe('c:\\work\\a.txt');
    expect(resolvePath('C:\\work', 'sub/a.txt').toLowerCase()).toBe('c:\\work\\sub\\a.txt');
  });
});

describe('openMode', () => {
  it('opens scripts and text in an editor, never the default app', () => {
    for (const f of ['C:\\p\\a.py', 'C:\\p\\a.JS', 'C:\\p\\a.cmd', 'C:\\p\\a.bat', 'C:\\p\\a.vbs', 'C:\\p\\a.hta', 'C:\\p\\a.sh', 'C:\\p\\a.txt']) {
      expect(openMode(f)).toBe('edit');
    }
  });

  it('opens known media and reveals binaries, shortcuts and unknown types', () => {
    expect(openMode('C:\\p\\a.png')).toBe('open');
    expect(openMode('C:\\p\\a.PDF')).toBe('open');
    for (const f of ['C:\\p\\a.exe', 'C:\\p\\a.lnk', 'C:\\p\\a.url', 'C:\\p\\a.msi', 'C:\\p\\a.chm', 'C:\\p\\a.svg', 'C:\\p\\noext']) expect(openMode(f)).toBe('reveal');
  });
});

describe('openMode by file name', () => {
  it('opens dot files and common extensionless text names in an editor', () => {
    for (const f of ['.env', '.gitignore', '.npmrc', '.editorconfig', 'README', 'LICENSE', 'CHANGELOG', 'Dockerfile', 'Makefile', 'Procfile']) {
      expect(openMode(`C:\\p\\${f}`)).toBe('edit');
    }
  });

  it('keeps unknown extensionless names on reveal', () => {
    expect(openMode('C:\\p\\a.out')).toBe('reveal');
    expect(openMode('C:\\p\\mystery')).toBe('reveal');
  });
});

describe('resolvePath with a UNC project folder', () => {
  const root = '\\\\nas\\share\\proj';

  it('accepts relative paths that stay on the same share', () => {
    expect(resolvePath(root, 'a/b.txt').toLowerCase()).toBe('\\\\nas\\share\\proj\\a\\b.txt');
    expect(resolvePath(root, '').toLowerCase()).toBe('\\\\nas\\share\\proj');
    expect(resolvePath('\\\\NAS\\Share\\proj', '../other/x.txt').toLowerCase()).toBe('\\\\nas\\share\\other\\x.txt');
  });

  it('rejects raw UNC input', () => {
    expect(() => resolvePath(root, '\\\\evil\\share\\a.txt')).toThrow(/UNC/);
  });
});

describe('terminal folder with brackets', () => {
  it('starts in a folder whose name contains [', async () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'kodawa-term-'));
    const dir = path.join(base, 'Site [v2]');
    mkdirSync(dir);
    try {
      setPaneSinks(() => undefined, () => undefined);
      clearTerminal();
      terminalState(dir);
      runInTerminal('(Get-Location).ProviderPath');
      await vi.waitFor(() => expect(terminalState(null).running).toBe(false), { timeout: 20_000 });
      expect(terminalState(null).lines.some((l) => l.kind === 'out' && l.text.trim().toLowerCase() === dir.toLowerCase())).toBe(true);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('createLineReader', () => {
  const collect = (chunks: string[]) => {
    const lines: string[] = [];
    const r = createLineReader((l) => lines.push(l));
    for (const c of chunks) r.data(c);
    r.end();
    return lines;
  };

  it('keeps a CRLF that is split across chunks as one break', () => {
    expect(collect(['line one\r', '\nline two\r\n'])).toEqual(['line one', 'line two']);
  });

  it('treats a lone CR as a break and drops a final CR', () => {
    expect(collect(['a\rb\r', 'c'])).toEqual(['a', 'b', 'c']);
    expect(collect(['tail\r'])).toEqual(['tail']);
  });
});

describe('terminalState', () => {
  it('sends pending lines before taking the snapshot', async () => {
    const events: TerminalEvent[] = [];
    setPaneSinks(() => undefined, (e) => events.push(e));
    clearTerminal();
    runInTerminal('Start-Sleep -Seconds 30');
    stopTerminal();
    events.length = 0;
    const s = terminalState(null);
    const batch = events.find((e) => e.type === 'lines');
    expect(batch && batch.type === 'lines' && batch.lines.some((l) => l.text === 'Stopped.')).toBe(true);
    expect(s.lines.some((l) => l.text === 'Stopped.')).toBe(true);
    await vi.waitFor(() => expect(terminalState(null).running).toBe(false), { timeout: 10_000 });
  }, 30_000);
});
