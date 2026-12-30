import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '' }, safeStorage: {}, session: {}, WebContentsView: class {}, BrowserWindow: class {} }));
vi.mock('../src/main/bedrock/clients', () => ({ runtimeClient: () => ({}), controlClient: () => ({}) }));

import { normalizeAddress } from '../src/main/browser/ai-browser';
import { parseProfile } from '../src/main/importers/profile';
import { readText } from '../src/main/importers/memories';
import { adoptLegacyMemories, deleteMemory, importMemory, initMemory, listMemories, removeImported, saveMemory } from '../src/main/store/memory';
import { applyEdit, filesTools, readTextFile, resolvePath } from '../src/main/tools/files-tools';
import { validateInput } from '../src/main/tools/registry';
import { runPowerShell } from '../src/main/tools/shell-tools';
import { maskForModel, maskForStorage, maskSecrets } from '../src/shared/mask';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-hard-'));

describe('shell runner', () => {
  const opts = (ms = 20_000) => ({ cwd: os.tmpdir(), timeoutMs: ms, signal: new AbortController().signal });

  it('returns when PowerShell exits even if a started program keeps the output pipe open', async () => {
    const t0 = Date.now();
    const r = await runPowerShell("Start-Process -NoNewWindow ping -ArgumentList '-n','8','127.0.0.1'; Write-Output started", opts());
    expect(r.output).toContain('started');
    expect(Date.now() - t0).toBeLessThan(5000);
  }, 30_000);

  it('gives programs no keyboard input, so prompts fail fast', async () => {
    const t0 = Date.now();
    await runPowerShell('cmd /c "set /p x=Type: "', opts());
    expect(Date.now() - t0).toBeLessThan(8000);
  }, 30_000);

  it('does not start once the chat was stopped', async () => {
    const c = new AbortController();
    c.abort();
    const r = await runPowerShell('Write-Output never', { cwd: os.tmpdir(), timeoutMs: 5000, signal: c.signal });
    expect(r.output).not.toContain('never');
  });

  it('runs long commands through a script file', async () => {
    const r = await runPowerShell(`$x = '${'a'.repeat(12_000)}'; Write-Output $x.Length`, opts());
    expect(r.output).toContain('12000');
  }, 30_000);
});

describe('files', () => {
  it('rejects control characters and network paths', () => {
    expect(() => resolvePath('C:/w', 'C:\new\test.txt')).toThrow(/control character/);
    expect(() => resolvePath('C:/w', '\\\\server\\share\\x')).toThrow(/Network/);
  });

  it('edits CRLF files with LF text', () => {
    expect(applyEdit('a\r\nb\r\nc', 'a\nb', 'x\ny').content).toBe('x\r\ny\r\nc');
  });

  it('reads UTF-16 and refuses binary files', async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'u.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hello', 'utf16le')]));
    fs.writeFileSync(path.join(dir, 'b.bin'), Buffer.from([1, 0, 2, 0, 3]));
    expect((await readTextFile(path.join(dir, 'u.txt'), 100)).text).toBe('hello');
    expect((await readTextFile(path.join(dir, 'b.bin'), 100)).binary).toBe(true);
    expect(readText(path.join(dir, 'u.txt'))).toBe('hello');
  });

  it('searches in a worker, with glob and a broken regex', async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'a.ts'), 'const one = 1;\nfunction sendMessage() {}\n');
    fs.writeFileSync(path.join(dir, 'b.md'), 'notes\n(unclosed');
    const search = filesTools(dir, () => false).find((t) => t.name === 'files_search')!;
    const signal = new AbortController().signal;
    expect((await search.run({ pattern: 'function\\s+send', glob: '*.ts' }, { signal })).text).toBe('a.ts:2: function sendMessage() {}');
    expect((await search.run({ pattern: '(unclosed' }, { signal })).text).toBe('b.md:2: (unclosed');
  });

  it('accepts empty strings for required fields', () => {
    const write = filesTools(tmp(), () => false).find((t) => t.name === 'files_write')!;
    expect(validateInput(write, { path: '__init__.py', content: '' })).toBeNull();
  });
});

describe('memory ownership', () => {
  it('leaves memories the user saved alone, and adopts old imports only when they match', () => {
    initMemory(new DatabaseSync(':memory:'));
    expect(importMemory('src', 'note_x', 'from the importer')).toBe('added');
    saveMemory('note_x', 'my own version');
    expect(importMemory('src', 'note_x', 'from the importer, newer')).toBe('skipped-edited');
    expect(removeImported('src', [])).toBe(0);
    expect(listMemories().find((m) => m.key === 'note_x')?.value).toBe('my own version');

    saveMemory('profile_gym_split', 'push pull legs');
    adoptLegacyMemories('claude-profile', [{ key: 'profile_gym_split', value: 'something else' }]);
    expect(removeImported('claude-profile', [])).toBe(0);
    expect(listMemories().map((m) => m.key)).toContain('profile_gym_split');

    deleteMemory('Note X');
    expect(listMemories().map((m) => m.key)).not.toContain('note_x');
  });

  it('masks secrets in imported values', () => {
    initMemory(new DatabaseSync(':memory:'));
    importMemory('src', 'token_note', 'my token is ghp_abcdefghijklmnopqrstuvwxyz0123456789AB ok');
    expect(listMemories()[0]?.value).not.toContain('ghp_');
  });
});

describe('masking', () => {
  it('catches more token kinds and cut-off private keys', () => {
    const text = [
      'Authorization: Bearer abcdEFGH1234ijklMNOP5678',
      'x-api-key: zyxwvutsrqponm12345',
      'password = abc',
      'hf_abcdefghijklmnopqrstuvwxyz0123456789',
      'https://discord.com/api/webhooks/123/abcDEF-xyz',
      '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA',
    ].join('\n');
    const out = maskForStorage(text);
    for (const secret of ['abcdEFGH1234', 'zyxwvutsrqponm', '= abc', 'hf_abc', 'webhooks/123', 'b3BlbnNzaC1']) expect(out).not.toContain(secret);
  });

  it('keeps disk sizes but hides account IDs', () => {
    expect(maskSecrets('Size: 512110190592')).toContain('512110190592');
    expect(maskSecrets('arn:aws:iam::123456789012:role/x')).not.toContain('123456789012');
  });

  it('is fast on long runs of dots and dashes', () => {
    const t0 = Date.now();
    maskForModel(`${'a.'.repeat(50_000)} ${'-'.repeat(50_000)}`);
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});

describe('small fixes', () => {
  it('turns words into a search and local servers into http', () => {
    expect(normalizeAddress('best pizza')).toMatch(/^https:\/\/duckduckgo\.com\/\?q=best%20pizza$/);
    expect(normalizeAddress('localhost:5173')).toBe('http://localhost:5173');
    expect(normalizeAddress('kodawa.dev')).toBe('https://kodawa.dev');
  });

  it('ignores headings in code blocks and keeps duplicate headings apart', () => {
    const md = '# About me\n## Notes\n- one\n```\n# not a heading\n```\n- two\n## Notes\n- three';
    expect(parseProfile(md).map((m) => m.key)).toEqual(['profile_notes', 'profile_notes_2']);
  });
});
