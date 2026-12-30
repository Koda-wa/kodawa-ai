import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConverseStreamOutput } from '@aws-sdk/client-bedrock-runtime';
import type { PaneEvent, TerminalEvent } from '../src/shared/ipc-types';

vi.mock('electron', () => ({ app: { getPath: () => '' } }));
vi.mock('../src/main/bedrock/clients', () => ({ runtimeClient: () => ({}) }));

import { countChanges, diffLines, toHunks } from '../src/shared/diff';
import { addMessage, createChat, deleteChat, forkChat, latestSideChat, listChats, listMessages, openDb, setPinned } from '../src/main/store/db';
import { changeDetail, listChanges, recordChange, revertChange } from '../src/main/panes/changes';
import { setPaneSinks } from '../src/main/panes/events';
import { getPlan, planTools } from '../src/main/panes/plan';
import { listTasks, stopTask, trackHelper } from '../src/main/panes/tasks';
import { clearTerminal, runInTerminal, stopTerminal, terminalState, terminalTools } from '../src/main/panes/terminal';
import { runAgent } from '../src/main/agent/loop';
import { agentTools } from '../src/main/tools/agents-tools';
import { filesTools } from '../src/main/tools/files-tools';

const signal = new AbortController().signal;
const paneEvents: PaneEvent[] = [];
const termEvents: TerminalEvent[] = [];
setPaneSinks(
  (e) => paneEvents.push(e),
  (e) => termEvents.push(e),
);

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-panes-test-'));
}

describe('line diff', () => {
  it('finds inserted, removed and changed lines with line numbers', () => {
    const d = diffLines('a\nb\nc\nd\n', 'a\nB\nc\nd\ne\n');
    expect(d.map((l) => `${l.type}:${l.text}`)).toEqual(['same:a', 'del:b', 'add:B', 'same:c', 'same:d', 'add:e']);
    expect(countChanges(d)).toEqual({ added: 2, removed: 1 });
    expect(d.find((l) => l.text === 'e')?.b).toBe(5);
    expect(d.find((l) => l.text === 'b')?.a).toBe(2);
  });

  it('treats CRLF and LF alike and handles empty sides', () => {
    expect(countChanges(diffLines('x\r\ny\r\n', 'x\ny\n'))).toEqual({ added: 0, removed: 0 });
    expect(countChanges(diffLines('', 'one\ntwo'))).toEqual({ added: 2, removed: 0 });
    expect(countChanges(diffLines('one\ntwo', ''))).toEqual({ added: 0, removed: 2 });
  });

  it('matches a brute-force edit count on random inputs', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let n = 0; n < 60; n++) {
      const a = Array.from({ length: Math.floor(rnd() * 12) }, () => 'abc'[Math.floor(rnd() * 3)]);
      const b = Array.from({ length: Math.floor(rnd() * 12) }, () => 'abc'[Math.floor(rnd() * 3)]);
      const d = diffLines(a.join('\n'), b.join('\n'));
      // Applying the diff gives back both sides.
      expect(d.filter((l) => l.type !== 'add').map((l) => l.text)).toEqual(a);
      expect(d.filter((l) => l.type !== 'del').map((l) => l.text)).toEqual(b);
      // And it is a shortest edit: edits = |a| + |b| - 2 * LCS.
      const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
      for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) lcs[i]![j] = a[i - 1] === b[j - 1] ? lcs[i - 1]![j - 1]! + 1 : Math.max(lcs[i - 1]![j]!, lcs[i]![j - 1]!);
      const { added, removed } = countChanges(d);
      expect(added + removed).toBe(a.length + b.length - 2 * lcs[a.length]![b.length]!);
    }
  });

  it('groups changes into hunks with context and merges close ones', () => {
    const before = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n');
    const after = before.replace('line 5', 'LINE 5').replace('line 8', 'LINE 8').replace('line 30', 'LINE 30');
    const hunks = toHunks(diffLines(before, after));
    expect(hunks).toHaveLength(2);
    expect(hunks[0]?.oldStart).toBe(2);
    expect(hunks[1]?.lines.some((l) => l.text === 'LINE 30')).toBe(true);
  });
});

describe('store: side chats, forks and pins', () => {
  beforeEach(() => {
    openDb(':memory:');
  });

  it('keeps side chats out of the sidebar and deletes them with their chat', () => {
    const main = createChat('Main', 'm');
    const side = createChat('Side', 'm', null, main);
    expect(listChats().map((c) => c.id)).toEqual([main]);
    expect(latestSideChat(main)).toBe(side);
    recordChange(main, 'C:/x.txt', null, 'x');
    deleteChat(main);
    expect(latestSideChat(main)).toBeNull();
    expect(listChanges(main)).toEqual([]);
  });

  it('forks up to a message and pins messages', () => {
    const chat = createChat('Plan trip', 'm');
    const m1 = addMessage({ chatId: chat, role: 'user', content: 'one', modelId: null, createdAt: 1 });
    const m2 = addMessage({ chatId: chat, role: 'assistant', content: 'two', modelId: 'm', createdAt: 2 });
    addMessage({ chatId: chat, role: 'user', content: 'three', modelId: null, createdAt: 3 });
    const fork = forkChat(chat, m2.id);
    expect(listMessages(fork).map((m) => m.content)).toEqual(['one', 'two']);
    expect(listChats().find((c) => c.id === fork)?.title).toBe('Plan trip (fork)');
    setPinned(m1.id, true);
    expect(listMessages(chat).find((m) => m.id === m1.id)?.pinned).toBe(true);
    setPinned(m1.id, false);
    expect(listMessages(chat).find((m) => m.id === m1.id)?.pinned).toBeUndefined();
  });
});

describe('Changes pane', () => {
  beforeEach(() => {
    openDb(':memory:');
  });

  it('records writes and edits from the file tools as one net change per file', async () => {
    const dir = tmpDir();
    const chat = createChat('c', 'm');
    const tools = filesTools(dir, () => false);
    const write = tools.find((t) => t.name === 'files_write')!;
    const edit = tools.find((t) => t.name === 'files_edit')!;
    await write.run({ path: 'notes.md', content: 'a\nb\n' }, { signal, chatId: chat, workdir: dir });
    await edit.run({ path: 'notes.md', old_text: 'b', new_text: 'B\nc' }, { signal, chatId: chat, workdir: dir });
    const [file] = listChanges(chat);
    expect(file).toMatchObject({ created: true, added: 3, removed: 0, edits: 2 });
    const d = await changeDetail(chat, file!.path);
    expect(d.before).toBeNull();
    expect(d.after).toBe('a\nB\nc\n');
    expect(paneEvents.some((e) => e.type === 'changes' && e.chatId === chat)).toBe(true);
    // Writing it back to how it was leaves nothing to show for an edited file.
    fs.writeFileSync(path.join(dir, 'old.txt'), 'same\n');
    await edit.run({ path: 'old.txt', old_text: 'same', new_text: 'diff' }, { signal, chatId: chat, workdir: dir });
    await edit.run({ path: 'old.txt', old_text: 'diff', new_text: 'same' }, { signal, chatId: chat, workdir: dir });
    expect(listChanges(chat).map((c) => path.basename(c.path))).toEqual(['notes.md']);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reverts: restores an edited file, removes a created one, and warns when the file changed since', async () => {
    const dir = tmpDir();
    const chat = createChat('c', 'm');
    const edited = path.join(dir, 'edited.txt');
    const created = path.join(dir, 'created.txt');
    fs.writeFileSync(edited, 'original\n');
    fs.writeFileSync(created, 'new\n');
    recordChange(chat, edited, 'original\n', 'changed\n');
    fs.writeFileSync(edited, 'changed\n');
    recordChange(chat, created, null, 'new\n');

    fs.writeFileSync(edited, 'changed by hand\n');
    const warn = await revertChange(chat, edited);
    expect(warn.ok).toBe(false);
    expect(fs.readFileSync(edited, 'utf8')).toBe('changed by hand\n');
    expect((await revertChange(chat, edited, true)).ok).toBe(true);
    expect(fs.readFileSync(edited, 'utf8')).toBe('original\n');

    expect((await revertChange(chat, created)).ok).toBe(true);
    expect(fs.existsSync(created)).toBe(false);
    expect(listChanges(chat)).toEqual([]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('Plan pane', () => {
  beforeEach(() => {
    openDb(':memory:');
  });

  it('saves the plan for the chat and rejects bad steps', async () => {
    const chat = createChat('c', 'm');
    const tool = planTools()[0]!;
    const steps = [
      { content: 'Read the code', status: 'completed' },
      { content: 'Fix the bug', status: 'in_progress' },
    ];
    expect(tool.summarize({ steps })).toBe('Plan: 1/2 done · Fix the bug');
    const r = await tool.run({ steps }, { signal, chatId: chat });
    expect(r.isError).toBeFalsy();
    expect(getPlan(chat)?.steps).toEqual(steps);
    expect(paneEvents.some((e) => e.type === 'plan' && e.chatId === chat && e.plan?.steps.length === 2)).toBe(true);
    expect((await tool.run({ steps: [{ content: 'x', status: 'doing' }] }, { signal, chatId: chat })).isError).toBe(true);
    expect((await tool.run({ steps }, { signal })).isError).toBe(true);
  });
});

async function* events(list: ConverseStreamOutput[]) {
  for (const e of list) yield e;
}

describe('Background tasks', () => {
  it('reports helpers as they run and stops one without stopping the rest', async () => {
    let release: () => void = () => {};
    const slowGate = new Promise<void>((r) => (release = r));
    const send = vi.fn(async (input: { messages?: Array<{ content?: Array<{ text?: string }> }>; system?: Array<{ text?: string }> }, s: AbortSignal) => {
      if (input.system?.[0]?.text?.includes('helper agent')) {
        const brief = input.messages?.[0]?.content?.[0]?.text ?? '';
        // The slow helper waits until it is stopped.
        if (brief === 'slow') await new Promise<void>((_, reject) => s.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
        else await slowGate;
        return events([
          { contentBlockDelta: { contentBlockIndex: 0, delta: { text: `report ${brief}` } } },
          { messageStop: { stopReason: 'end_turn' } },
          { metadata: { usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10 } } },
        ] as ConverseStreamOutput[]);
      }
      if (send.mock.calls.filter((c) => !c[0].system?.[0]?.text?.includes('helper agent')).length === 1) {
        return events([
          { contentBlockStart: { contentBlockIndex: 0, start: { toolUse: { toolUseId: 'a1', name: 'agents_run' } } } },
          { contentBlockDelta: { contentBlockIndex: 0, delta: { toolUse: { input: '{"tasks":[{"title":"Fast","prompt":"fast"},{"title":"Slow","prompt":"slow"}]}' } } } },
          { messageStop: { stopReason: 'tool_use' } },
        ] as ConverseStreamOutput[]);
      }
      return events([{ contentBlockDelta: { contentBlockIndex: 0, delta: { text: 'ok' } } }, { messageStop: { stopReason: 'end_turn' } }] as ConverseStreamOutput[]);
    });
    const chat = 'chat-tasks';
    const run = runAgent({
      modelId: 'm',
      system: 'main',
      turns: [{ role: 'user', text: 'go' }],
      tools: agentTools(),
      signal,
      chatId: chat,
      onText: () => {},
      onTool: () => {},
      onHelper: (state, stop) => trackHelper(chat, state, stop),
      send: send as never,
    });
    await vi.waitFor(() => expect(listTasks(chat).filter((t) => t.status === 'running')).toHaveLength(2));
    stopTask(listTasks(chat).find((t) => t.title === 'Slow')!.id);
    release();
    await run;
    const tasks = listTasks(chat);
    expect(tasks.find((t) => t.title === 'Fast')).toMatchObject({ status: 'done', report: 'report fast', steps: 1, outputTokens: 3 });
    expect(tasks.find((t) => t.title === 'Slow')).toMatchObject({ status: 'stopped', report: 'Stopped by the user.' });
    expect(paneEvents.some((e) => e.type === 'tasks' && e.chatId === chat)).toBe(true);
  });
});

describe('Terminal pane', () => {
  it('runs commands, keeps cd for the next one, streams output and can be stopped', async () => {
    const dir = tmpDir();
    clearTerminal();
    expect(terminalState(dir).cwd).toBe(dir);
    runInTerminal(`cd '${path.join(dir)}'; New-Item -ItemType Directory sub | Out-Null; cd sub`);
    await vi.waitFor(() => expect(terminalState(null).running).toBe(false), { timeout: 20_000 });
    expect(terminalState(null).cwd).toBe(path.join(dir, 'sub'));
    runInTerminal("Write-Output ('TERM' + '-LINE'); Write-Error 'bad thing'");
    await vi.waitFor(() => expect(terminalState(null).running).toBe(false), { timeout: 20_000 });
    const lines = terminalState(null).lines;
    expect(lines.some((l) => l.kind === 'out' && l.text === 'TERM-LINE')).toBe(true);
    expect(lines.find((l) => l.kind === 'cmd')?.cwd).toBe(dir);
    expect(termEvents.some((e) => e.type === 'lines')).toBe(true);
    const read = await terminalTools()[0]!.run({ lines: 20 }, { signal });
    expect(read.text).toContain('TERM-LINE');
    expect(read.text).toContain(`PS ${path.join(dir, 'sub')}> Write-Output`);

    const t0 = Date.now();
    runInTerminal('Start-Sleep -Seconds 30');
    expect(() => runInTerminal('Write-Output again')).toThrow(/still running/);
    stopTerminal();
    await vi.waitFor(() => expect(terminalState(null).running).toBe(false), { timeout: 10_000 });
    expect(Date.now() - t0).toBeLessThan(8000);
    expect(terminalState(null).lines.some((l) => l.kind === 'info' && l.text === 'Stopped.')).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);
});
