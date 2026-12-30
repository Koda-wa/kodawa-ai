import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readCodex, splitByOffsets } from '../src/main/importers/sources';
import { projectFolder, projectName } from '../src/main/importers';
import { maskForStorage } from '../src/shared/mask';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-import-'));

describe('splitByOffsets', () => {
  it('cuts a body into steps by UTF-8 byte offsets', () => {
    const body = 'pehla सवाल' + 'second';
    const second = Buffer.byteLength('pehla सवाल');
    expect(splitByOffsets(body, JSON.stringify([[0, 0], [4, second]]))).toEqual([
      { step: 0, text: 'pehla सवाल' },
      { step: 4, text: 'second' },
    ]);
  });
});

describe('project folders', () => {
  it('maps worktrees to their repo, drops scratch folders, names the home folder', () => {
    expect(projectFolder('C:\\ExcelMaster\\excelmasters\\.claude\\worktrees\\zen-payne', 'C:\\Users\\alex')).toBe(path.normalize('C:\\ExcelMaster\\excelmasters'));
    expect(projectFolder('C:\\Users\\alex\\AppData\\Roaming\\Claude\\scratch-workspaces\\x', 'C:\\Users\\alex')).toBeNull();
    expect(projectName('C:\\Users\\alex')).toBe('alex');
    expect(projectName('C:\\Users\\alex\\Desktop\\Fitness App')).toBe('Fitness App');
  });
});

describe('readers', () => {
  it('reads Codex sessions without injected context', async () => {
    const dir = path.join(home, '.codex', 'sessions', '2026', '12', '01');
    fs.mkdirSync(dir, { recursive: true });
    const lines = [
      { type: 'session_meta', timestamp: '2026-12-01T10:00:00Z', payload: { id: 's1', cwd: 'C:\\Users\\alex\\Desktop\\ZIM' } },
      { type: 'response_item', timestamp: '2026-12-01T10:00:01Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>cwd</environment_context>' }] } },
      { type: 'response_item', timestamp: '2026-12-01T10:00:02Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'fix the build' }] } },
      { type: 'response_item', timestamp: '2026-12-01T10:00:03Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] } },
    ];
    fs.writeFileSync(path.join(dir, 'rollout-1.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n'));
    const [chat] = await readCodex(home);
    expect(chat).toMatchObject({ key: 'codex:s1', folder: 'C:\\Users\\alex\\Desktop\\ZIM', title: 'fix the build' });
    expect(chat!.messages.map((m) => [m.role, m.text])).toEqual([['user', 'fix the build'], ['assistant', 'Done.']]);
  });

});

describe('maskForStorage', () => {
  it('masks tokens and passwords but keeps normal text', () => {
    const fakeGh = 'ghp_' + 'a'.repeat(36);
    const out = maskForStorage(`token ${fakeGh} and DB_PASSWORD=hunter2hunter2 and mongodb://user:pass1234@host`);
    expect(out).not.toContain(fakeGh);
    expect(out).not.toContain('hunter2hunter2');
    expect(out).not.toContain('pass1234');
    expect(maskForStorage('physics ke do chapter')).toBe('physics ke do chapter');
  });
});

describe('project folder edge cases', () => {
  it('drops temp and relative folders and handles empty offsets', () => {
    expect(projectFolder('C:\\Users\\alex\\AppData\\Local\\Temp\\xyz', 'C:\\Users\\alex')).toBeNull();
    expect(projectFolder('bin', 'C:\\Users\\alex')).toBeNull();
    expect(projectFolder('C:\\WINDOWS\\system32', 'C:\\Users\\alex')).toBeNull();
    expect(projectFolder('C:\\Users\\alex\\.gemini\\antigravity-cli\\bin', 'C:\\Users\\alex')).toBeNull();
    expect(splitByOffsets('', '')).toEqual([]);
    expect(splitByOffsets('only text', '')).toEqual([{ step: 0, text: 'only text' }]);
  });
});

describe('installed program folders', () => {
  it('are not projects', () => {
    expect(projectFolder('C:\\Users\\alex\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin', 'C:\\Users\\alex')).toBeNull();
    expect(projectFolder('C:\\Users\\alex\\Desktop\\Testing\\workspace', 'C:\\Users\\alex')).toBe(path.normalize('C:\\Users\\alex\\Desktop\\Testing\\workspace'));
  });
});
