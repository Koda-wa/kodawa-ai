import { describe, expect, it, vi } from 'vitest';
import type { ConverseStreamOutput } from '@aws-sdk/client-bedrock-runtime';

vi.mock('../src/main/bedrock/clients', () => ({ runtimeClient: () => ({}) }));

import { runAgent, userNote } from '../src/main/agent/loop';
import type { Tool } from '../src/main/tools/types';

type Sent = { messages?: Array<{ role?: string; content?: Array<{ text?: string; toolResult?: unknown }> }> };

async function* toolCall(): AsyncGenerator<ConverseStreamOutput> {
  yield { contentBlockStart: { contentBlockIndex: 0, start: { toolUse: { toolUseId: 't1', name: 'echo' } } } } as ConverseStreamOutput;
  yield { contentBlockDelta: { contentBlockIndex: 0, delta: { toolUse: { input: '{"text":"a"}' } } } } as ConverseStreamOutput;
  yield { messageStop: { stopReason: 'tool_use' } } as ConverseStreamOutput;
}

async function* say(text: string): AsyncGenerator<ConverseStreamOutput> {
  yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text } } } as ConverseStreamOutput;
  yield { messageStop: { stopReason: 'end_turn' } } as ConverseStreamOutput;
}

const echo: Tool = {
  name: 'echo',
  title: 'Echo',
  description: 'Echo',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
  summarize: () => 'Echo',
  run: async () => ({ text: 'echoed' }),
};

const lastUser = (input: Sent) => [...(input.messages ?? [])].reverse().find((m) => m.role === 'user');

describe('messages sent while the AI works', () => {
  it('reach the model with the next tool results', async () => {
    const inbox = ['Also check the footer.'];
    const sent: Sent[] = [];
    const send = vi.fn(async (input: Sent) => {
      sent.push(structuredClone(input));
      return send.mock.calls.length === 1 ? toolCall() : say('Done, footer checked too.');
    });
    let text = '';
    await runAgent({
      modelId: 'm', system: 's', turns: [{ role: 'user', text: 'fix the header' }], tools: [echo],
      signal: new AbortController().signal, onText: (d) => (text += d), onTool: () => {},
      takeMessages: () => inbox.splice(0), send: send as never,
    });
    const content = lastUser(sent[1]!)?.content ?? [];
    expect(content[0]?.toolResult).toBeTruthy();
    expect(content[1]?.text).toBe(userNote(['Also check the footer.']));
    expect(text).toContain('footer checked');
  });

  it('turn into the next step when the answer was already finished', async () => {
    let calls = 0;
    const takeMessages = () => (calls++ === 0 ? ['One more thing: say BANANA.'] : []);
    const sent: Sent[] = [];
    const send = vi.fn(async (input: Sent) => {
      sent.push(structuredClone(input));
      return send.mock.calls.length === 1 ? say('First answer.') : say('BANANA');
    });
    let text = '';
    await runAgent({
      modelId: 'm', system: 's', turns: [{ role: 'user', text: 'hi' }], tools: [],
      signal: new AbortController().signal, onText: (d) => (text += d), onTool: () => {},
      takeMessages, send: send as never,
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(sent[1]!.messages?.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(lastUser(sent[1]!)?.content?.[0]?.text).toContain('say BANANA');
    expect(text).toContain('First answer.');
    expect(text).toContain('BANANA');
  });

  it('are never taken by helper agents', async () => {
    const taken: string[] = [];
    const tools: Tool[] = [
      {
        name: 'agents_run', title: 'Helpers', description: 'Helpers',
        inputSchema: { type: 'object', properties: {} },
        summarize: () => 'Helpers',
        run: async (_i, ctx) => ({ text: (await ctx.spawn!({ title: 'One', prompt: 'p' })).text }),
      },
    ];
    const send = vi.fn(async (input: Sent & { system?: Array<{ text?: string }> }) => {
      if (input.system?.[0]?.text?.includes('helper agent')) return say('helper report');
      return send.mock.calls.filter((c) => !(c[0] as { system?: Array<{ text?: string }> }).system?.[0]?.text?.includes('helper agent')).length === 1
        ? (async function* () {
            yield { contentBlockStart: { contentBlockIndex: 0, start: { toolUse: { toolUseId: 'a1', name: 'agents_run' } } } } as ConverseStreamOutput;
            yield { contentBlockDelta: { contentBlockIndex: 0, delta: { toolUse: { input: '{}' } } } } as ConverseStreamOutput;
            yield { messageStop: { stopReason: 'tool_use' } } as ConverseStreamOutput;
          })()
        : say('main done');
    });
    await runAgent({
      modelId: 'm', system: 'main', turns: [{ role: 'user', text: 'go' }], tools,
      signal: new AbortController().signal, onText: () => {}, onTool: () => {},
      takeMessages: () => {
        taken.push('asked');
        return [];
      },
      send: send as never,
    });
    // Asked once at the main run's tool boundary and once at its end; never from inside the helper.
    expect(taken).toHaveLength(2);
  });
});
