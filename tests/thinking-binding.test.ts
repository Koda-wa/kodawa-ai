import { describe, expect, it, vi } from 'vitest';
import type { ConverseStreamOutput, Message } from '@aws-sdk/client-bedrock-runtime';

vi.mock('../src/main/bedrock/clients', () => ({ runtimeClient: () => ({}) }));

import { runAgent, stripThinking, withBinding } from '../src/main/agent/loop';
import type { Tool } from '../src/main/tools/types';

async function* thinkThenCall(id: string) {
  yield { contentBlockDelta: { contentBlockIndex: 0, delta: { reasoningContent: { text: 'Plan.' } } } } as ConverseStreamOutput;
  yield { contentBlockDelta: { contentBlockIndex: 0, delta: { reasoningContent: { signature: 'sig-1' } } } } as ConverseStreamOutput;
  yield { contentBlockStart: { contentBlockIndex: 1, start: { toolUse: { toolUseId: id, name: 'wait' } } } } as ConverseStreamOutput;
  yield { contentBlockDelta: { contentBlockIndex: 1, delta: { toolUse: { input: '{}' } } } } as ConverseStreamOutput;
  yield { messageStop: { stopReason: 'tool_use' } } as ConverseStreamOutput;
}
async function* say(text: string) {
  yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text } } } as ConverseStreamOutput;
  yield { messageStop: { stopReason: 'end_turn' } } as ConverseStreamOutput;
}

const wait: Tool = { name: 'wait', title: 'Wait', description: 'Wait', inputSchema: { type: 'object', properties: {} }, summarize: () => 'Waited', run: async () => ({ text: 'waited' }) };
const REFUSED =
  'The model returned the following errors: messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. ' +
  'Remove the block, or set `thinking.block_binding.prefix_mismatch_behavior` to "drop_block".';

interface Sent {
  messages: Message[];
  fields: Record<string, unknown> | undefined;
}

/** A model that thinks, calls a tool, thinks and calls it again, then answers; `refuse` decides when a request fails. */
function model(refuse: (s: Sent, n: number) => string | null) {
  const sent: Sent[] = [];
  const replies = [() => thinkThenCall('t1'), () => thinkThenCall('t2'), () => say('Done.')];
  const send = vi.fn(async (input: { messages?: Message[]; additionalModelRequestFields?: Record<string, unknown> }) => {
    const s = { messages: structuredClone(input.messages ?? []), fields: structuredClone(input.additionalModelRequestFields) };
    sent.push(s);
    const error = refuse(s, sent.length);
    if (error) throw Object.assign(new Error(error), { name: 'ValidationException' });
    return replies.shift()!();
  });
  return { send, sent };
}

const hasThinking = (s: Sent) => s.messages.some((m) => m.content?.some((b) => b.reasoningContent));
const drops = (s: Sent) => JSON.stringify(s.fields ?? {}).includes('drop_block');

async function run(send: unknown) {
  let text = '';
  await runAgent({
    modelId: 'global.anthropic.claude-opus-5-6',
    system: '',
    turns: [{ role: 'user', text: 'Go' }],
    tools: [wait],
    signal: new AbortController().signal,
    onText: (t) => (text += t),
    onTool: () => {},
    send: send as never,
  });
  return text;
}

describe('thinking blocks Bedrock refuses to take back', () => {
  it('are dropped by Bedrock from then on, and the run finishes', async () => {
    // The third request replays thinking from the first step and is refused, as after a tool list change.
    const m = model((s, n) => (n === 3 && hasThinking(s) && !drops(s) ? REFUSED : null));
    expect(await run(m.send)).toBe('Done.');
    expect(drops(m.sent[3]!)).toBe(true);
    // The rest of the run keeps asking Bedrock to drop what it cannot use, with the thinking blocks still sent.
    expect(drops(m.sent.at(-1)!)).toBe(true);
    expect(hasThinking(m.sent.at(-1)!)).toBe(true);
    expect(m.sent[3]!.fields).toMatchObject({ anthropic_beta: ['thinking-binding-controls-2026-08-01'], thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } } });
  });

  it('are left out when dropping is refused too', async () => {
    const m = model((s, n) => (n >= 3 && hasThinking(s) ? REFUSED : null));
    expect(await run(m.send)).toBe('Done.');
    expect(hasThinking(m.sent.at(-1)!)).toBe(false);
    // The tool calls and their results stay in the history.
    expect(m.sent.at(-1)!.messages.flatMap((x) => x.content ?? []).filter((b) => b.toolUse || b.toolResult)).toHaveLength(4);
  });

  it('leave other model fields alone until a refusal', () => {
    const fields = { thinking: { type: 'adaptive' }, output_config: { effort: 'high' } };
    expect(withBinding(fields, 'keep')).toBe(fields);
    expect(withBinding(fields, 'drop')).toMatchObject({ output_config: { effort: 'high' } });
    const msgs: Message[] = [{ role: 'assistant', content: [{ reasoningContent: { reasoningText: { text: 'x', signature: 's' } } }] }];
    stripThinking(msgs);
    expect(msgs[0]!.content).toEqual([{ text: '…' }]);
  });
});
