import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import type { ConverseStreamOutput } from '@aws-sdk/client-bedrock-runtime';

vi.mock('electron', () => ({ app: { getPath: () => '' } }));
vi.mock('../src/main/bedrock/clients', () => ({ runtimeClient: () => ({}) }));

import { applyEdit, resolvePath } from '../src/main/tools/files-tools';
import { initMemory, listMemories, memoryPrompt, memoryTools, saveMemory } from '../src/main/store/memory';
import { runAgent, type ToolEvent } from '../src/main/agent/loop';
import type { Tool } from '../src/main/tools/types';

describe('file paths and edits', () => {
  const root = path.resolve('C:/work/Kodawa AI');
  it('resolves relative paths in the working folder and keeps absolute ones', () => {
    expect(resolvePath(root, 'notes/a.txt')).toBe(path.join(root, 'notes', 'a.txt'));
    expect(resolvePath(root, '')).toBe(root);
    expect(resolvePath(root, 'C:/Windows/win.ini')).toBe(path.resolve('C:/Windows/win.ini'));
  });
  it('replaces exact text once, or everywhere when asked', () => {
    expect(applyEdit('a b a', 'b', 'c')).toEqual({ content: 'a c a', count: 1 });
    expect(applyEdit('a b a', 'a', 'x', true)).toEqual({ content: 'x b x', count: 2 });
    expect(applyEdit('cost $1', '$1', '$&2').content).toBe('cost $&2');
  });
  it('refuses missing or ambiguous text', () => {
    expect(() => applyEdit('abc', 'zzz', 'y')).toThrow(/not found/);
    expect(() => applyEdit('a a', 'a', 'b')).toThrow(/2 times/);
  });
});

describe('memory store', () => {
  initMemory(new DatabaseSync(':memory:'));

  it('normalises keys, upserts and builds the prompt block', () => {
    saveMemory('JEE Plan', 'Session 1 in January');
    saveMemory('jee_plan', 'Session 1 in January, Session 2 in April');
    expect(listMemories()).toHaveLength(1);
    expect(memoryPrompt()).toContain('- jee_plan: Session 1 in January, Session 2 in April');
  });

  it('rejects empty values and credential-looking values from the tool', async () => {
    expect(() => saveMemory('x', '  ')).toThrow(/empty/);
    const save = memoryTools().find((t) => t.name === 'memory_save')!;
    const r = await save.run({ key: 'aws', value: `key ${'AKIA' + 'ABCDEFGHIJKLMNOP'}` }, { signal: new AbortController().signal });
    expect(r.isError).toBe(true);
    const ok = await save.run({ key: 'editor', value: 'uses token-based auth in VS Code' }, { signal: new AbortController().signal });
    expect(ok.isError).toBeFalsy();
  });
});

describe('approvals', () => {
  async function* events(list: ConverseStreamOutput[]) {
    for (const e of list) yield e;
  }
  const risky: Tool = {
    name: 'desktop_Click',
    title: 'Desktop: Click',
    description: 'click',
    inputSchema: { type: 'object', properties: { x: { type: 'number' } }, required: ['x'] },
    summarize: () => 'Desktop Click',
    group: 'desktop',
    needsApproval: () => true,
    run: vi.fn(async () => ({ text: 'clicked' })),
  };

  function send() {
    let n = 0;
    return vi.fn(async () => {
      n++;
      if (n === 1) {
        return events([
          { contentBlockStart: { contentBlockIndex: 0, start: { toolUse: { toolUseId: 'a1', name: 'desktop_Click' } } } },
          { contentBlockDelta: { contentBlockIndex: 0, delta: { toolUse: { input: '{"x":5}' } } } },
          { messageStop: { stopReason: 'tool_use' } },
        ] as ConverseStreamOutput[]);
      }
      return events([{ messageStop: { stopReason: 'end_turn' } }] as ConverseStreamOutput[]);
    });
  }

  it('does not run the tool when the user denies it', async () => {
    const seen: ToolEvent[] = [];
    await runAgent({
      modelId: 'm', system: '', turns: [{ role: 'user', text: 'go' }], tools: [risky], signal: new AbortController().signal,
      onText: () => {}, onTool: (e) => seen.push(e), approve: async () => false, send: send() as never,
    });
    expect(risky.run).not.toHaveBeenCalled();
    expect(seen.map((e) => e.status)).toEqual(['waiting', 'error']);
  });

  it('runs the tool after the user allows it', async () => {
    const seen: ToolEvent[] = [];
    await runAgent({
      modelId: 'm', system: '', turns: [{ role: 'user', text: 'go' }], tools: [risky], signal: new AbortController().signal,
      onText: () => {}, onTool: (e) => seen.push(e), approve: async () => true, send: send() as never,
    });
    expect(risky.run).toHaveBeenCalledTimes(1);
    expect(seen.map((e) => e.status)).toEqual(['waiting', 'running', 'done']);
  });
});
