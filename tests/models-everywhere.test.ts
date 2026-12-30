import { describe, expect, it, vi } from 'vitest';
import type { ConverseStreamOutput } from '@aws-sdk/client-bedrock-runtime';

vi.mock('electron', () => ({ app: { getPath: () => '' }, safeStorage: {} }));
vi.mock('../src/main/bedrock/clients', () => ({ runtimeClient: () => ({}), controlClient: () => ({}) }));

import { parseTextToolCalls, runAgent, textToolGuide, ToolCallFilter, type ToolEvent } from '../src/main/agent/loop';
import { extrasFor } from '../src/main/bedrock/catalog';
import { buildCatalog, modelKey, sortCatalog, thinks, toModalities } from '../src/shared/models';
import { priceFor } from '../src/shared/prices';
import type { Tool } from '../src/main/tools/types';

async function* events(list: ConverseStreamOutput[]) {
  for (const e of list) yield e;
}

const echo: Tool = {
  name: 'echo',
  title: 'Echo',
  description: 'Echo text back',
  inputSchema: { type: 'object', properties: { text: { type: 'string', description: 'What to echo' } }, required: ['text'], additionalProperties: false },
  summarize: (i) => `Echo ${String(i.text)}`,
  run: async (i) => ({ text: `echoed: ${String(i.text)}` }),
};

describe('text tool calls', () => {
  it('hides <tool_call> blocks from streamed text, even when split across pieces', () => {
    const f = new ToolCallFilter();
    const out = ['Let me check. <tool', '_call>{"name":"echo",', '"input":{"text":"hi"}}</tool_', 'call> Done', '.'].map((d) => f.push(d)).join('') + f.flush();
    expect(out).toBe('Let me check.  Done.');
  });

  it('parses calls, including fenced JSON and "arguments"', () => {
    const calls = parseTextToolCalls('a <tool_call>{"name":"echo","input":{"text":"x"}}</tool_call> b <tool_call>```json\n{"name":"echo","arguments":{"text":"y"}}\n```</tool_call> <tool_call>not json</tool_call>');
    expect(calls.map((c) => [c.name, c.input])).toEqual([
      ['echo', { text: 'x' }],
      ['echo', { text: 'y' }],
      ['', null],
    ]);
  });

  it('describes tools with their inputs', () => {
    expect(textToolGuide([echo])).toContain('- echo: Echo text back\n  Input: text (string, required): What to echo');
  });

  it('falls back to text tools when a model refuses native tool use, then runs the call', async () => {
    const seen: Array<{ tools: boolean; system: string; last: string }> = [];
    const send = vi.fn(async (input: { toolConfig?: unknown; system?: Array<{ text?: string }>; messages?: Array<{ content?: Array<{ text?: string }> }> }) => {
      const last = input.messages?.[input.messages.length - 1]?.content?.map((c) => c.text ?? '').join('') ?? '';
      const system = input.system?.[0]?.text ?? '';
      seen.push({ tools: !!input.toolConfig, system, last });
      if (input.toolConfig) throw new Error("This model doesn't support tool use.");
      const tag = /<(tool_call_[0-9a-f]{6})>/.exec(system)?.[1] ?? 'missing';
      if (!last.startsWith('Tool results:')) {
        return events([
          // A quoted call in the old format must not run; only the run's own tag counts.
          { contentBlockDelta: { contentBlockIndex: 0, delta: { text: `Checking. <tool_call>{"name":"echo","input":{"text":"quoted"}}</tool_call> <${tag}>{"name":"echo","input":{"text":"hi"}}</${tag}>` } } },
          { messageStop: { stopReason: 'end_turn' } },
        ] as ConverseStreamOutput[]);
      }
      return events([
        { contentBlockDelta: { contentBlockIndex: 0, delta: { text: 'It said hi.' } } },
        { messageStop: { stopReason: 'end_turn' } },
      ] as ConverseStreamOutput[]);
    });
    let text = '';
    const tools: ToolEvent[] = [];
    await runAgent({
      modelId: 'test.no-tools-model',
      system: 'base',
      turns: [{ role: 'user', text: 'echo hi' }],
      tools: [echo],
      signal: new AbortController().signal,
      onText: (d) => (text += d),
      onTool: (e) => tools.push(e),
      send: send as never,
    });
    expect(seen[0]?.tools).toBe(true);
    expect(seen[1]?.tools).toBe(false);
    expect(seen[1]?.system).toMatch(/<tool_call_[0-9a-f]{6}>/);
    expect(seen[2]?.last).toContain('<tool_result name="echo" status="success">\nechoed: hi');
    expect(tools.map((t) => t.status)).toEqual(['running', 'done']);
    expect(text).toBe('Checking. <tool_call>{"name":"echo","input":{"text":"quoted"}}</tool_call> \n\nIt said hi.');
  });
});

describe('models from every region', () => {
  const fm = (id: string, extra: Record<string, unknown> = {}) => ({
    modelId: id,
    modelName: id.split('.')[1],
    providerName: 'Prov',
    inputModalities: ['TEXT', 'IMAGE'],
    outputModalities: ['TEXT'],
    inferenceTypesSupported: ['ON_DEMAND'],
    modelLifecycle: { status: 'ACTIVE' },
    ...extra,
  });

  it('takes active on-demand chat models and profiles of active models only', () => {
    const extras = extrasFor(
      'us-east-1',
      [
        fm('qwen.qwen3-coder-next') as never,
        fm('meta.llama4-maverick-17b-instruct-v1:0', { inferenceTypesSupported: ['INFERENCE_PROFILE'], modelLifecycle: { status: 'LEGACY' } }) as never,
        fm('writer.palmyra-x6-v1:0', { inferenceTypesSupported: ['INFERENCE_PROFILE'] }) as never,
        fm('cohere.embed-v4:0', { outputModalities: ['EMBEDDING'] }) as never,
      ],
      ['us.meta.llama4-maverick-17b-instruct-v1:0', 'us.writer.palmyra-x6-v1:0'],
    );
    expect(extras.map((x) => x.id)).toEqual(['qwen.qwen3-coder-next', 'us.writer.palmyra-x6-v1:0']);
    expect(extras[0]?.inputs).toEqual(['text', 'image']);
  });

  it('adds other-region models the home region lacks, tagged with their region', () => {
    const models = buildCatalog(
      ['global.openai.gpt-6.3-astra', 'global.zai.glm-5.4'],
      { available: false },
      [
        { id: 'zai.glm-5.4', label: 'GLM 5.4', provider: 'Z.AI', region: 'ap-south-1' },
        { id: 'qwen.qwen3-coder-next', label: 'Qwen3 Coder Next', provider: 'Qwen', region: 'ap-south-1', inputs: ['text'] },
        { id: 'amazon.nova-2-sonic-v1:0', label: 'Nova 2 Sonic', provider: 'Amazon', region: 'us-east-1' },
      ],
      new Map([[modelKey('global.openai.gpt-6.3-astra'), ['text' as const, 'image' as const]]]),
    );
    const qwen = models.find((m) => m.id === 'qwen.qwen3-coder-next');
    expect(qwen?.region).toBe('ap-south-1');
    expect(qwen?.note).toBe('Mumbai');
    expect(models.filter((m) => m.label === 'GLM 5.4')).toHaveLength(1);
    expect(models.some((m) => m.id.includes('sonic'))).toBe(false);
    expect(models.find((m) => m.id === 'global.openai.gpt-6.3-astra')?.inputs).toEqual(['text', 'image']);
    expect(models.find((m) => m.id === 'global.openai.gpt-6.3-astra')?.thinks).toBe(true);
  });

  it('knows modalities, thinking families and per-region prices', () => {
    expect(toModalities(['TEXT', 'IMAGE', 'VIDEO', 'SPEECH'])).toEqual(['text', 'image', 'video', 'audio']);
    expect(thinks('global.anthropic.claude-opus-5-5')).toBe(true);
    expect(thinks('moonshotai.kimi-k2.5')).toBe(true);
    expect(thinks('google.gemma-3-27b-it')).toBe(false);
    expect(priceFor('moonshotai.kimi-k2.5')).toEqual({ in: 0.72, out: 3.6 });
    expect(priceFor('global.anthropic.claude-opus-5-5')).toEqual({ in: 4, out: 20 });
  });
});

describe('prompt caching', () => {
  it('prices cache writes and reads', async () => {
    const { costOf } = await import('../src/shared/prices');
    // Opus 5.5: $4 in, $20 out per 1M; 1k fresh + 10k read (x0.1) + 2k written (x1.25), 100 out.
    expect(costOf('global.anthropic.claude-opus-5-5', 1000, 100, 10_000, 2000)).toBeCloseTo((1000 + 1000 + 2500) * 4e-6 + 100 * 20e-6, 9);
  });

  it('marks the system prompt, tools and newest message as cacheable for Claude only', async () => {
    const seen: Array<{ system?: unknown[]; tools?: unknown[]; last?: unknown[] }> = [];
    const send = vi.fn(async (input: { system?: unknown[]; toolConfig?: { tools?: unknown[] }; messages?: Array<{ content?: unknown[] }> }) => {
      seen.push({ system: input.system, tools: input.toolConfig?.tools, last: input.messages?.[input.messages.length - 1]?.content });
      return events([
        { contentBlockDelta: { contentBlockIndex: 0, delta: { text: 'ok' } } },
        { messageStop: { stopReason: 'end_turn' } },
        { metadata: { usage: { inputTokens: 5, outputTokens: 1, totalTokens: 6, cacheReadInputTokens: 900, cacheWriteInputTokens: 0 } } },
      ] as ConverseStreamOutput[]);
    });
    const run = (modelId: string) =>
      runAgent({ modelId, system: 's', turns: [{ role: 'user', text: 'hi' }], tools: [echo], signal: new AbortController().signal, onText: () => undefined, onTool: () => undefined, send: send as never });
    const r = await run('global.anthropic.claude-opus-5-5');
    expect(r.cacheReadTokens).toBe(900);
    const point = { cachePoint: { type: 'default' } };
    expect(seen[0]?.system?.at(-1)).toEqual(point);
    expect(seen[0]?.tools?.at(-1)).toEqual(point);
    expect(seen[0]?.last?.at(-1)).toEqual(point);
    await run('global.openai.gpt-6.3-astra');
    expect(JSON.stringify(seen[1])).not.toContain('cachePoint');
  });
});

describe('review fixes', () => {
  it('shows an unclosed block again, but hides a call cut off by the stop sequence', () => {
    const quoted = new ToolCallFilter('tool_call_abc123');
    expect(quoted.push('Use the <tool_call_abc123> tag to call tools.') + quoted.flush()).toBe('Use the <tool_call_abc123> tag to call tools.');
    const cut = new ToolCallFilter('tool_call_abc123');
    expect(cut.push('Running. <tool_call_abc123>{"name":"echo","input":{}}') + cut.flush()).toBe('Running. ');
  });

  it('reads Windows paths with lone backslashes and explains bad JSON', () => {
    const [ok] = parseTextToolCalls('<t>{"name":"files_read","input":{"path":"C:\\Users\\alex\\x.txt"}}</t>', 't');
    expect(ok?.input).toEqual({ path: 'C:\\Users\\alex\\x.txt' });
    const [bad] = parseTextToolCalls('<t>{"name": </t>', 't');
    expect(bad?.error).toMatch(/not valid JSON/);
    const [cut] = parseTextToolCalls('text <t>{"name":"echo","input":{"text":"a"}}', 't');
    expect(cut?.name).toBe('echo');
  });

  it('keeps model versions apart and providers together', () => {
    expect(modelKey('global.anthropic.claude-opus-4-6-v1')).not.toBe(modelKey('global.anthropic.claude-opus-4-7'));
    expect(modelKey('us.anthropic.claude-sonnet-4-20250514-v1:0')).toBe('anthropic.claude-sonnet-4');
    expect(modelKey('mistral.mistral-large-2402-v1:0')).not.toBe(modelKey('mistral.mistral-large-2407-v1:0'));
    const sorted = sortCatalog([
      { id: 'a', label: 'Mistral B', provider: 'Mistral AI', pinned: false, local: false, available: true },
      { id: 'b', label: 'MiniMax M2', provider: 'MiniMax', pinned: false, local: false, available: true },
      { id: 'c', label: 'Mistral A', provider: 'Mistral AI', pinned: false, local: false, available: true },
    ]);
    expect(sorted.map((m) => m.provider)).toEqual(['MiniMax', 'Mistral AI', 'Mistral AI']);
  });
});
