import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConverseStreamOutput } from '@aws-sdk/client-bedrock-runtime';

vi.mock('electron', () => ({ app: { getPath: () => '' } }));
vi.mock('../src/main/bedrock/clients', () => ({ runtimeClient: () => ({}) }));
vi.mock('../src/main/store/memory', () => ({ memoryPrompt: () => '' }));

import { addMessage, createChat, database, forkChat, openDb } from '../src/main/store/db';
import { changeDetail, listChanges, recordChange, revertChange } from '../src/main/panes/changes';
import { usageSummary } from '../src/main/store/usage';
import { systemPrompt } from '../src/main/persona';
import { newUsage, runAgent, type ToolEvent } from '../src/main/agent/loop';
import { agentTools } from '../src/main/tools/agents-tools';
import { filesTools } from '../src/main/tools/files-tools';
import type { Tool } from '../src/main/tools/types';

const signal = new AbortController().signal;

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-data-test-'));
}

const ev = (list: unknown[]) =>
  (async function* () {
    for (const e of list) yield e as ConverseStreamOutput;
  })();

describe('Changes: one row per file, exact bytes, broken chains', () => {
  beforeEach(() => openDb(':memory:'));

  it('keeps a single row per chat and file however often it is written', () => {
    const chat = createChat('c', 'm');
    const file = 'C:/work/A.txt';
    let prev: string | null = null;
    for (let n = 0; n < 40; n++) {
      const next = `version ${n}\n`;
      recordChange(chat, n % 2 ? file.toLowerCase() : file, prev, next);
      prev = next;
    }
    const rows = database().prepare('SELECT COUNT(*) AS n FROM file_changes WHERE chat_id = ?').get(chat) as { n: number };
    expect(rows.n).toBe(1);
    expect(listChanges(chat)[0]).toMatchObject({ created: true, edits: 40 });
  });

  it('warns on revert when someone else changed the file between two AI writes, and restores the original on force', async () => {
    const dir = tmpDir();
    const chat = createChat('c', 'm');
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(file, 'X\n');
    recordChange(chat, file, 'X\n', 'Y\n');
    fs.writeFileSync(file, 'W\n'); // the user's own edit
    recordChange(chat, file, 'W\n', 'Z\n');
    fs.writeFileSync(file, 'Z\n');
    const r = await revertChange(chat, file);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/between the AI's writes/);
    expect(fs.readFileSync(file, 'utf8')).toBe('Z\n');
    expect((await revertChange(chat, file, true)).ok).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toBe('X\n');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reverts an unbroken chain without a warning', async () => {
    const dir = tmpDir();
    const chat = createChat('c', 'm');
    const file = path.join(dir, 'a.txt');
    fs.writeFileSync(file, 'one\n');
    recordChange(chat, file, 'one\n', 'two\n');
    recordChange(chat, file, 'two\n', 'three\n');
    fs.writeFileSync(file, 'three\n');
    expect((await changeDetail(chat, file)).before).toBe('one\n');
    expect((await revertChange(chat, file)).ok).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toBe('one\n');
    expect(listChanges(chat)).toEqual([]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('restores the exact original bytes, including a byte order mark', async () => {
    const dir = tmpDir();
    const chat = createChat('c', 'm');
    const write = filesTools(dir, () => false).find((t) => t.name === 'files_write')!;
    const original = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('caf\u00e9\r\nline\r\n', 'utf8')]);
    fs.writeFileSync(path.join(dir, 'bom.txt'), original);
    await write.run({ path: 'bom.txt', content: 'new\n' }, { signal, chatId: chat, workdir: dir });
    expect((await revertChange(chat, path.join(dir, 'bom.txt'))).ok).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'bom.txt')).equals(original)).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('lists files that are not UTF-8 text as changed, without a diff or a revert', async () => {
    const dir = tmpDir();
    const chat = createChat('c', 'm');
    const tools = filesTools(dir, () => false);
    const write = tools.find((t) => t.name === 'files_write')!;
    const edit = tools.find((t) => t.name === 'files_edit')!;
    const legacy = Buffer.from('Caf\xe9 = 1\n', 'latin1');
    fs.writeFileSync(path.join(dir, 'legacy.ini'), legacy);
    await write.run({ path: 'legacy.ini', content: 'fresh\n' }, { signal, chatId: chat, workdir: dir });
    fs.writeFileSync(path.join(dir, 'legacy2.ini'), legacy);
    await edit.run({ path: 'legacy2.ini', old_text: '= 1', new_text: '= 2' }, { signal, chatId: chat, workdir: dir });
    const listed = listChanges(chat);
    expect(listed).toHaveLength(2);
    expect(listed.every((f) => f.unrestorable && !f.created && f.added === 0 && f.removed === 0)).toBe(true);
    const detail = await changeDetail(chat, path.join(dir, 'legacy.ini'));
    expect(detail).toMatchObject({ unrestorable: true, before: null, after: '' });
    const r = await revertChange(chat, path.join(dir, 'legacy.ini'), true);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/cannot be restored/);
    expect(fs.readFileSync(path.join(dir, 'legacy.ini'), 'utf8')).toBe('fresh\n');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('marks a recorded file as broken when a later write could not be read as text', async () => {
    const dir = tmpDir();
    const chat = createChat('c', 'm');
    const file = path.join(dir, 'a.txt');
    recordChange(chat, file, 'one\n', 'two\n');
    recordChange(chat, file, undefined, 'three\n');
    fs.writeFileSync(file, 'three\n');
    expect((await revertChange(chat, file)).ok).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('keeps a skipped first write unrestorable when the next write is readable', async () => {
    const dir = tmpDir();
    const chat = createChat('c', 'm');
    const file = path.join(dir, 'blob.dat');
    recordChange(chat, file, undefined, 'first\n');
    recordChange(chat, file, 'first\n', 'second\n');
    fs.writeFileSync(file, 'second\n');
    expect(listChanges(chat)[0]).toMatchObject({ unrestorable: true, created: false, added: 0, removed: 0, edits: 2 });
    expect((await revertChange(chat, file)).ok).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe('second\n');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('exposes broken in the list and the detail', async () => {
    const dir = tmpDir();
    const chat = createChat('c', 'm');
    const file = path.join(dir, 'a.txt');
    recordChange(chat, file, 'X\n', 'Y\n');
    expect(listChanges(chat)[0]).toMatchObject({ broken: false, unrestorable: false });
    recordChange(chat, file, 'W\n', 'Z\n');
    expect(listChanges(chat)[0]?.broken).toBe(true);
    fs.writeFileSync(file, 'Z\n');
    expect((await changeDetail(chat, file)).broken).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('updates after and the counts when the before of a later write is unreadable', async () => {
    const chat = createChat('c', 'm');
    const file = 'C:/work/b.txt';
    recordChange(chat, file, 'one\n', 'two\n');
    recordChange(chat, file, undefined, 'one\ntwo\nthree\n');
    expect(listChanges(chat)[0]).toMatchObject({ broken: true, added: 2, removed: 0, edits: 2 });
    recordChange(chat, file, 'one\ntwo\nthree\n', Buffer.from([0, 1, 2]));
    const d = await changeDetail(chat, file);
    expect(d.after).toBe('one\ntwo\nthree\n');
    expect(d.stale).toBe(true);
    expect(listChanges(chat)[0]).toMatchObject({ added: 2, edits: 3, stale: true });
  });

  it("tells the AI's own write that could not be kept apart from edits made outside the chat", async () => {
    const dir = tmpDir();
    const chat = createChat('c', 'm');
    const file = path.join(dir, 'c.txt');
    fs.writeFileSync(file, 'one\n');
    recordChange(chat, file, 'one\n', 'two\n');
    // The AI's next write is binary: nothing else touched the file.
    recordChange(chat, file, 'two\n', Buffer.from([0, 1, 2]));
    expect(listChanges(chat)[0]).toMatchObject({ broken: false, stale: true });
    fs.writeFileSync(file, Buffer.from([0, 1, 2]));
    const warned = await revertChange(chat, file);
    expect(warned.ok).toBe(false);
    expect(warned.message).toMatch(/latest write/);
    // A later write that is kept brings the diff up to date and is not counted as an outside edit.
    recordChange(chat, file, Buffer.from([0, 1, 2]), 'three\n');
    expect(listChanges(chat)[0]).toMatchObject({ broken: false, stale: false });
    fs.writeFileSync(file, 'three\n');
    expect(await revertChange(chat, file)).toMatchObject({ ok: true, message: 'Restored the file.' });
    expect(fs.readFileSync(file, 'utf8')).toBe('one\n');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('drops an older file_changes table shape on open', () => {
    const dir = tmpDir();
    const db = path.join(dir, 'old.sqlite');
    openDb(db);
    database().exec('DROP TABLE file_changes');
    database().exec('CREATE TABLE file_changes (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, path TEXT NOT NULL, before TEXT, after TEXT NOT NULL, created_at INTEGER NOT NULL)');
    database().close();
    openDb(db);
    const cols = (database().prepare('PRAGMA table_info(file_changes)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toContain('file_key');
    database().close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('Usage', () => {
  beforeEach(() => openDb(':memory:'));
  afterEach(() => vi.useRealTimers());

  it('does not count forked copies again', () => {
    const chat = createChat('c', 'm');
    addMessage({ chatId: chat, role: 'user', content: 'hi', modelId: null });
    const a = addMessage({ chatId: chat, role: 'assistant', content: 'yo', modelId: 'm', inputTokens: 10, outputTokens: 5 });
    const before = usageSummary(30).byModel.find((m) => m.modelId === 'm');
    forkChat(chat, a.id);
    const after = usageSummary(30).byModel.find((m) => m.modelId === 'm');
    expect(before).toMatchObject({ messages: 1, outputTokens: 5 });
    expect(after).toMatchObject({ messages: 1, outputTokens: 5 });
  });

  it('steps days with the calendar across a clock change', () => {
    const tz = process.env.TZ;
    process.env.TZ = 'America/New_York';
    try {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 2, 15, 12, 0, 0));
      const days = usageSummary(30).byDay.map((d) => d.day);
      expect(days).toHaveLength(30);
      expect(new Set(days).size).toBe(30);
      expect(days).toContain('2026-03-08');
      expect(days[0]).toBe('2026-02-14');
      expect(days[29]).toBe('2026-03-15');
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });
});

describe('Usage in zones with a clock change at midnight', () => {
  beforeEach(() => openDb(':memory:'));
  afterEach(() => vi.useRealTimers());

  it.each([
    // A few days after a clock change at local midnight, so the change is inside the window and before today.
    ['America/Santiago', '2026-09-10T16:00:00Z'],
    ['America/Havana', '2026-03-12T16:00:00Z'],
    ['Asia/Beirut', '2026-04-02T09:00:00Z'],
  ])('keeps every day, including today, in %s', (zone, now) => {
    const tz = process.env.TZ;
    process.env.TZ = zone;
    try {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(now));
      const days = usageSummary(10).byDay.map((d) => d.day);
      const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      expect(days).toHaveLength(10);
      expect(new Set(days).size).toBe(10);
      expect(days[9]).toBe(key(new Date()));
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });
});

describe('Prompt', () => {
  beforeEach(() => openDb(':memory:'));

  it('leaves plan_update out for helpers and side chats only', () => {
    expect(systemPrompt(true)).toContain('plan_update');
    expect(systemPrompt(true, null, undefined, { plan: false })).not.toContain('plan_update');
  });
});

describe('Helper runs', () => {
  it('credits helper tokens to the parent as they arrive, once, even when the chat is stopped', async () => {
    const parent = new AbortController();
    const seen: number[] = [];
    const send = vi.fn(async (input: { system?: Array<{ text?: string }> }, s: AbortSignal) => {
      if (input.system?.[0]?.text?.includes('helper agent')) {
        return (async function* () {
          yield { metadata: { usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10 } } } as ConverseStreamOutput;
          await new Promise<void>((_, reject) => s.addEventListener('abort', () => setTimeout(() => reject(new Error('aborted')), 50), { once: true }));
        })();
      }
      return ev([
        { contentBlockStart: { contentBlockIndex: 0, start: { toolUse: { toolUseId: 'a1', name: 'agents_run' } } } },
        { contentBlockDelta: { contentBlockIndex: 0, delta: { toolUse: { input: '{"tasks":[{"title":"H","prompt":"p"}]}' } } } },
        { messageStop: { stopReason: 'tool_use' } },
        { metadata: { usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 } } },
      ]);
    });
    const usage = newUsage();
    const run = runAgent({
      modelId: 'm', system: 'main', turns: [{ role: 'user', text: 'go' }], tools: agentTools(), signal: parent.signal, usage,
      onText: () => {}, onTool: () => {}, onUsage: (d) => seen.push(d.outputTokens), send: send as never,
    });
    await vi.waitFor(() => expect(usage.outputTokens).toBe(13));
    parent.abort();
    await expect(run).rejects.toThrow();
    // The helper's stream settles later; nothing is added after the run was saved.
    await new Promise((r) => setTimeout(r, 120));
    expect(usage).toMatchObject({ inputTokens: 107, outputTokens: 13 });
    expect(seen).toEqual([10, 3]);
  });

  it('finishes a stopped helper tool card and hands the stop signal to approve', async () => {
    let stopHelper: () => void = () => {};
    let approveSignal: AbortSignal | undefined;
    const risky: Tool = {
      name: 'risky', title: 'Risky', description: 'needs approval', inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      summarize: () => 'Risky thing', needsApproval: () => true, run: async () => ({ text: 'ran' }),
    };
    const send = vi.fn(async (input: { system?: Array<{ text?: string }> }) => {
      if (input.system?.[0]?.text?.includes('helper agent')) {
        return ev([
          { contentBlockStart: { contentBlockIndex: 0, start: { toolUse: { toolUseId: 'r1', name: 'risky' } } } },
          { contentBlockDelta: { contentBlockIndex: 0, delta: { toolUse: { input: '{}' } } } },
          { messageStop: { stopReason: 'tool_use' } },
        ]);
      }
      if (send.mock.calls.filter((c) => !c[0].system?.[0]?.text?.includes('helper agent')).length === 1) {
        return ev([
          { contentBlockStart: { contentBlockIndex: 0, start: { toolUse: { toolUseId: 'a1', name: 'agents_run' } } } },
          { contentBlockDelta: { contentBlockIndex: 0, delta: { toolUse: { input: '{"tasks":[{"title":"H","prompt":"p"}]}' } } } },
          { messageStop: { stopReason: 'tool_use' } },
        ]);
      }
      return ev([{ contentBlockDelta: { contentBlockIndex: 0, delta: { text: 'ok' } } }, { messageStop: { stopReason: 'end_turn' } }]);
    });
    const events: ToolEvent[] = [];
    const run = runAgent({
      modelId: 'm', system: 'main', turns: [{ role: 'user', text: 'go' }], tools: [...agentTools(), risky], signal, mode: 'ask',
      onText: () => {}, onTool: (e) => events.push(e), onHelper: (_s, stop) => (stopHelper = stop),
      approve: (_e, s) => {
        approveSignal = s;
        return new Promise<boolean>(() => {});
      },
      send: send as never,
    });
    await vi.waitFor(() => expect(events.some((e) => e.status === 'waiting')).toBe(true));
    stopHelper();
    await run;
    expect(approveSignal?.aborted).toBe(true);
    expect(events.find((e) => e.name === 'risky' && e.status === 'error')).toMatchObject({ error: 'Stopped', title: 'H · Risky' });
  });
});
