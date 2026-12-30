import { describe, expect, it, vi } from 'vitest';
import type { ConverseStreamOutput, Message } from '@aws-sdk/client-bedrock-runtime';

vi.mock('../src/main/bedrock/clients', () => ({ runtimeClient: () => ({}) }));

import { capToolText, contextLimit, estimateTokens, fitTo, limitFromError, MAX_TOOL_CHARS, shrinkOldResults } from '../src/main/agent/context';
import { runAgent } from '../src/main/agent/loop';
import type { Tool } from '../src/main/tools/types';

const VIDEO = 'AAAAIGZ0eXBpc29t'.repeat(300_000); // about 4.8 MB of base64, like a video read as media

function* call(id: string, name = 'read'): Generator<ConverseStreamOutput> {
  yield { contentBlockStart: { contentBlockIndex: 0, start: { toolUse: { toolUseId: id, name } } } };
  yield { contentBlockDelta: { contentBlockIndex: 0, delta: { toolUse: { input: '{}' } } } };
  yield { messageStop: { stopReason: 'tool_use' } };
}
function* say(text: string): Generator<ConverseStreamOutput> {
  yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text } } };
  yield { messageStop: { stopReason: 'end_turn' } };
}
async function* stream(gen: Generator<ConverseStreamOutput>) {
  yield* gen;
}

describe('tool output and the context window', () => {
  it('leaves binary data out and cuts very long text in the middle', () => {
    expect(capToolText(`{"data":"${VIDEO}"}`)).toMatch(/^\{"data":"\[\d+ KB of binary data left out\]"\}$/);
    const long = capToolText('line\n'.repeat(100_000));
    expect(long.length).toBeLessThan(MAX_TOOL_CHARS + 400);
    expect(long).toContain('characters left out');
    expect(long.startsWith('line\n')).toBe(true);
    expect(capToolText('short')).toBe('short');
    // One kind of character over and over is not binary data.
    expect(capToolText('z'.repeat(5_000))).toBe('z'.repeat(5_000));
  });

  it('reads the limit out of Bedrock refusals', () => {
    expect(limitFromError('The model returned the following errors: prompt is too long: 2179605 tokens > 1000000 maximum')).toBe(1_000_000);
    expect(limitFromError("This model's maximum context length is 400000 tokens.")).toBe(400_000);
    expect(limitFromError('Input is too long for requested model.')).toBe(0);
    expect(limitFromError('The model returned the following errors: Your input exceeds the context window of this model. Please adjust your input and try again.')).toBe(0);
    expect(limitFromError('The provided request is not valid')).toBeNull();
    expect(contextLimit('global.anthropic.claude-opus-5-6')).toBe(1_000_000);
    expect(contextLimit('global.anthropic.claude-opus-5-6', 900_000)).toBe(900_000);
  });

  it('shortens old results first and keeps the newest ones whole', () => {
    const big = 'x'.repeat(90_000);
    const messages: Message[] = [];
    for (let i = 0; i < 8; i++) {
      messages.push({ role: 'assistant', content: [{ toolUse: { toolUseId: `t${i}`, name: 'read', input: {} } }] });
      messages.push({ role: 'user', content: [{ toolResult: { toolUseId: `t${i}`, content: [{ text: big }] } }] });
    }
    expect(shrinkOldResults(messages, 4)).toBe(6);
    expect(messages.at(-1)!.content![0]!.toolResult!.content![0]!.text).toBe(big);
    expect(messages[1]!.content![0]!.toolResult!.content![0]!.text).toMatch(/left out to keep the conversation/);
    expect(fitTo(messages, 70_000)).toBe(true);
    expect(estimateTokens(messages)).toBeLessThanOrEqual(70_000);
  });

  it('keeps a video read as text out of the next request', async () => {
    const media: Tool = { name: 'read', title: 'Read', description: 'Read', inputSchema: { type: 'object', properties: {} }, summarize: () => 'Read', run: async () => ({ text: JSON.stringify({ type: 'blob', data: VIDEO }) }) };
    const replies = [stream(call('m1')), stream(say('Done'))];
    const sizes: number[] = [];
    await runAgent({
      modelId: 'global.anthropic.claude-opus-5-6', system: '', turns: [{ role: 'user', text: 'Read the video' }], tools: [media],
      signal: new AbortController().signal, onText: () => {}, onTool: () => {},
      send: (async (input: { messages?: Message[] }) => {
        sizes.push(JSON.stringify(input.messages).length);
        return replies.shift()!;
      }) as never,
    });
    expect(sizes[1]!).toBeLessThan(5_000);
  });

  it('makes room and asks again when Bedrock says the prompt is too long', async () => {
    let n = 0;
    // Different output each time, so the run is not taken for a stuck loop.
    const big: Tool = { name: 'read', title: 'Read', description: 'Read', inputSchema: { type: 'object', properties: {} }, summarize: () => 'Read', run: async () => ({ text: `${n++} ${'lorem ipsum '.repeat(8_500)}` }) };
    const replies = [stream(call('a')), stream(call('b')), stream(call('c')), stream(say('Done'))];
    const sizes: number[] = [];
    let refused = 0;
    let text = '';
    await runAgent({
      modelId: 'global.openai.gpt-6.3-astra', system: '', turns: [{ role: 'user', text: 'Read three times' }], tools: [big],
      signal: new AbortController().signal, onText: (t) => (text += t), onTool: () => {},
      send: (async (input: { messages?: Message[] }) => {
        const size = JSON.stringify(input.messages).length;
        // The pretend model holds about 90k tokens.
        if (size / 3 > 90_000) {
          refused++;
          throw Object.assign(new Error('prompt is too long: 100512 tokens > 90000 maximum'), { name: 'ValidationException' });
        }
        sizes.push(size);
        return replies.shift()!;
      }) as never,
    });
    expect(text).toBe('Done');
    expect(refused).toBe(1);
    // After the refusal the next requests are planned against the limit Bedrock named, so there is no second one.
    expect(Math.max(...sizes) / 3).toBeLessThanOrEqual(90_000);
  });
});
