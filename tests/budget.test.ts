import { describe, expect, it, vi } from 'vitest';
import type { ConverseStreamOutput } from '@aws-sdk/client-bedrock-runtime';

vi.mock('../src/main/bedrock/clients', () => ({ runtimeClient: () => ({}) }));

import { runAgent } from '../src/main/agent/loop';
import { callCost, DEFAULT_SPEND_LIMIT_USD, spendLimitFrom } from '../src/main/agent/budget';
import { KODAVA_LOCAL_ID } from '@shared/models';
import type { Tool } from '../src/main/tools/types';

async function* events(list: ConverseStreamOutput[]) {
  for (const e of list) yield e;
}

const echo: Tool = {
  name: 'echo',
  title: 'Echo',
  description: 'Echo',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
  summarize: () => 'Echo',
  run: async (i) => ({ text: `echoed ${String(i.text)}` }),
};

describe('spending limit per answer', () => {
  it('defaults to $1,000 and takes a positive number from the setting', () => {
    expect(DEFAULT_SPEND_LIMIT_USD).toBe(1000);
    expect(spendLimitFrom(null)).toBe(1000);
    expect(spendLimitFrom('250')).toBe(250);
    for (const bad of ['0', '-5', 'lots', '']) expect(spendLimitFrom(bad)).toBe(1000);
  });

  it('prices calls with the model price and never counts an unknown price as free', () => {
    const d = { inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: 0 };
    // GPT-6.3 Astra: $8 per 1M input, $40 per 1M output.
    expect(callCost('global.openai.gpt-6.3-astra', d)).toBeCloseTo(12, 5);
    expect(callCost('acme.unknown-model-v1', d)).toBeCloseTo(22.5, 5);
    expect(callCost(KODAVA_LOCAL_ID, d)).toBe(0);
  });

  it('stops before the next model call once the answer reaches its limit', async () => {
    let n = 0;
    const send = vi.fn(async () => {
      n++;
      return events([
        { contentBlockStart: { contentBlockIndex: 0, start: { toolUse: { toolUseId: `b${n}`, name: 'echo' } } } },
        { contentBlockDelta: { contentBlockIndex: 0, delta: { toolUse: { input: JSON.stringify({ text: `call ${n}` }) } } } },
        { messageStop: { stopReason: 'tool_use' } },
        { metadata: { usage: { inputTokens: 1000, outputTokens: 100, totalTokens: 1100 } } },
      ] as ConverseStreamOutput[]);
    });
    let spent = 0;
    let text = '';
    await runAgent({
      modelId: 'm',
      system: '',
      turns: [{ role: 'user', text: 'go' }],
      tools: [echo],
      signal: new AbortController().signal,
      onText: (d) => (text += d),
      onTool: () => {},
      send: send as never,
      onUsage: () => {
        spent += 0.4;
      },
      budget: { usd: 1, spent: () => spent },
    });
    // $0.40, $0.80, $1.20: the fourth call never starts.
    expect(send).toHaveBeenCalledTimes(3);
    expect(text).toContain('spending limit of $1.00');
    expect(text).toContain('about $1.20 used, helpers included');
  });
});
