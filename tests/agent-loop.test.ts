import { describe, expect, it, vi } from 'vitest';
import type { ConverseStreamOutput } from '@aws-sdk/client-bedrock-runtime';

vi.mock('../src/main/bedrock/clients', () => ({ runtimeClient: () => ({}) }));

import { MAX_STEPS, runAgent, STUCK_REPEATS, type ToolEvent } from '../src/main/agent/loop';
import type { Tool } from '../src/main/tools/types';

async function* events(list: ConverseStreamOutput[]) {
  for (const e of list) yield e;
}

const echoTool: Tool = {
  name: 'echo',
  title: 'Echo',
  description: 'Echo text back',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
  summarize: (i) => `Echo ${String(i.text)}`,
  run: async (i) => ({ text: `echoed: ${String(i.text)}` }),
};

describe('runAgent', () => {
  it('runs a tool call, sends the result back, and keeps reasoning blocks with the call', async () => {
    const sent: unknown[] = [];
    const send = vi.fn(async (input: { messages?: unknown[] }) => {
      sent.push(structuredClone(input.messages));
      if (send.mock.calls.length === 1) {
        return events([
          { contentBlockDelta: { contentBlockIndex: 0, delta: { reasoningContent: { text: 'think', signature: 'sig' } } } },
          { contentBlockDelta: { contentBlockIndex: 1, delta: { text: 'Let me check.' } } },
          { contentBlockStart: { contentBlockIndex: 2, start: { toolUse: { toolUseId: 't1', name: 'echo' } } } },
          { contentBlockDelta: { contentBlockIndex: 2, delta: { toolUse: { input: '{"text":' } } } },
          { contentBlockDelta: { contentBlockIndex: 2, delta: { toolUse: { input: '"hi"}' } } } },
          { messageStop: { stopReason: 'tool_use' } },
          { metadata: { usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } } },
        ] as ConverseStreamOutput[]);
      }
      return events([
        { contentBlockDelta: { contentBlockIndex: 0, delta: { text: 'Done.' } } },
        { messageStop: { stopReason: 'end_turn' } },
        { metadata: { usage: { inputTokens: 20, outputTokens: 2, totalTokens: 22 } } },
      ] as ConverseStreamOutput[]);
    });

    let text = '';
    const tools: ToolEvent[] = [];
    const r = await runAgent({
      modelId: 'm',
      system: 's',
      turns: [{ role: 'user', text: 'go' }],
      tools: [echoTool],
      signal: new AbortController().signal,
      onText: (d) => (text += d),
      onTool: (e) => tools.push(e),
      send: send as never,
    });

    expect(send).toHaveBeenCalledTimes(2);
    expect(text).toBe('Let me check.\n\nDone.');
    expect(tools.map((t) => t.status)).toEqual(['running', 'done']);
    expect(r).toMatchObject({ inputTokens: 30, outputTokens: 7, stopReason: 'end_turn' });

    const second = sent[1] as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    expect(second[1]!.role).toBe('assistant');
    expect(second[1]!.content[0]).toEqual({ reasoningContent: { reasoningText: { text: 'think', signature: 'sig' } } });
    expect(second[1]!.content[2]).toEqual({ toolUse: { toolUseId: 't1', name: 'echo', input: { text: 'hi' } } });
    expect(second[2]!.content[0]).toEqual({ toolResult: { toolUseId: 't1', status: 'success', content: [{ text: 'echoed: hi' }] } });
  });

  it('reports bad input to the model instead of running the tool', async () => {
    const run = vi.spyOn(echoTool, 'run');
    let calls = 0;
    const send = vi.fn(async () => {
      calls++;
      if (calls === 1) {
        return events([
          { contentBlockStart: { contentBlockIndex: 0, start: { toolUse: { toolUseId: 't2', name: 'echo' } } } },
          { contentBlockDelta: { contentBlockIndex: 0, delta: { toolUse: { input: '{}' } } } },
          { messageStop: { stopReason: 'tool_use' } },
        ] as ConverseStreamOutput[]);
      }
      return events([{ messageStop: { stopReason: 'end_turn' } }] as ConverseStreamOutput[]);
    });
    const tools: ToolEvent[] = [];
    await runAgent({
      modelId: 'm', system: '', turns: [{ role: 'user', text: 'go' }], tools: [echoTool],
      signal: new AbortController().signal, onText: () => {}, onTool: (e) => tools.push(e), send: send as never,
    });
    expect(run).not.toHaveBeenCalled();
    expect(tools[0]).toMatchObject({ status: 'error', error: 'Missing required field "text".' });
  });

  it('stops after maxSteps even if the model keeps asking for tools', async () => {
    const send = vi.fn(async () =>
      events([
        { contentBlockStart: { contentBlockIndex: 0, start: { toolUse: { toolUseId: 'x', name: 'echo' } } } },
        { contentBlockDelta: { contentBlockIndex: 0, delta: { toolUse: { input: '{"text":"a"}' } } } },
        { messageStop: { stopReason: 'tool_use' } },
      ] as ConverseStreamOutput[]),
    );
    await runAgent({
      modelId: 'm', system: '', turns: [{ role: 'user', text: 'go' }], tools: [echoTool], maxSteps: 3,
      signal: new AbortController().signal, onText: () => {}, onTool: () => {}, send: send as never,
    });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('keeps working well past 200 steps by default, and pauses only at the high backstop', async () => {
    expect(MAX_STEPS).toBeGreaterThanOrEqual(1000);
    let n = 0;
    const send = vi.fn(async () => {
      n++;
      if (n > 250) return events([{ contentBlockDelta: { contentBlockIndex: 0, delta: { text: 'All done.' } } }, { messageStop: { stopReason: 'end_turn' } }] as ConverseStreamOutput[]);
      return events([
        { contentBlockStart: { contentBlockIndex: 0, start: { toolUse: { toolUseId: `s${n}`, name: 'echo' } } } },
        { contentBlockDelta: { contentBlockIndex: 0, delta: { toolUse: { input: JSON.stringify({ text: `page ${n}` }) } } } },
        { messageStop: { stopReason: 'tool_use' } },
      ] as ConverseStreamOutput[]);
    });
    let text = '';
    await runAgent({
      modelId: 'm', system: '', turns: [{ role: 'user', text: 'go' }], tools: [echoTool],
      signal: new AbortController().signal, onText: (d) => (text += d), onTool: () => {}, send: send as never,
    });
    expect(send).toHaveBeenCalledTimes(251);
    expect(text).toBe('All done.');
  });

  it('stops a stuck run that repeats the same call with the same result', async () => {
    const send = vi.fn(async () =>
      events([
        { contentBlockStart: { contentBlockIndex: 0, start: { toolUse: { toolUseId: 'x', name: 'echo' } } } },
        { contentBlockDelta: { contentBlockIndex: 0, delta: { toolUse: { input: '{"text":"same"}' } } } },
        { messageStop: { stopReason: 'tool_use' } },
      ] as ConverseStreamOutput[]),
    );
    let text = '';
    const r = await runAgent({
      modelId: 'm', system: '', turns: [{ role: 'user', text: 'go' }], tools: [echoTool],
      signal: new AbortController().signal, onText: (d) => (text += d), onTool: () => {}, send: send as never,
    });
    expect(send).toHaveBeenCalledTimes(STUCK_REPEATS);
    expect(r.steps).toBe(STUCK_REPEATS);
    expect(text).toContain(`the same step ran ${STUCK_REPEATS} times in a row`);
    expect(text).not.toContain('Paused after');
  });
});
