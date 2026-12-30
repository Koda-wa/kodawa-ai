import { describe, expect, it, vi } from 'vitest';
import type { ConverseStreamOutput, Message } from '@aws-sdk/client-bedrock-runtime';

vi.mock('../src/main/bedrock/clients', () => ({ runtimeClient: () => ({}) }));

import { runAgent } from '../src/main/agent/loop';
import { repairMessages, wellFormed } from '../src/main/agent/well-formed';
import type { Tool } from '../src/main/tools/types';

const HALF = '\ud83d'; // the first half of an emoji such as a bird
const BIRD = '\ud83d\udc26';
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe('broken characters', () => {
  it('are replaced, and whole emoji are kept', () => {
    expect(wellFormed(`cut ${HALF}`)).toBe('cut \uFFFD');
    expect(wellFormed(`\udc26 tail`)).toBe('\uFFFD tail');
    expect(wellFormed(`bird ${BIRD}`)).toBe(`bird ${BIRD}`);
  });

  it('are repaired in text, tool calls and tool results, but not in thinking or picture bytes', () => {
    const bytes = new Uint8Array([0xd8, 0x3d]);
    const messages: Message[] = [
      { role: 'user', content: [{ text: `a${HALF}` }, { image: { format: 'png', source: { bytes } } }] },
      {
        role: 'assistant',
        content: [{ reasoningContent: { reasoningText: { text: `t${HALF}`, signature: 's' } } }, { toolUse: { toolUseId: 'x', name: 'n', input: { q: `b${HALF}`, list: [`c${HALF}`] } } }],
      },
      { role: 'user', content: [{ toolResult: { toolUseId: 'x', content: [{ text: `d${HALF}` }, { json: { e: `f${HALF}` } }] } }] },
    ];
    repairMessages(messages);
    const text = JSON.stringify(messages.map((m) => m.content?.filter((b) => !b.reasoningContent && !b.image)));
    expect(LONE.test(JSON.parse(text).flat(9).join(''))).toBe(false);
    expect(text).not.toMatch(/\\ud83d/i);
    expect(messages[1]!.content![0]!.reasoningContent!.reasoningText!.text).toBe(`t${HALF}`);
    expect(messages[0]!.content![1]!.image!.source!.bytes).toBe(bytes);
  });

  it('never reach Bedrock from a tool that cut its output in half', async () => {
    const cut: Tool = { name: 'read', title: 'Read', description: 'Read', inputSchema: { type: 'object', properties: {} }, summarize: () => 'Read', run: async () => ({ text: `pigeons ${BIRD}`.slice(0, -1) }) };
    const replies = [
      (async function* () {
        yield { contentBlockStart: { contentBlockIndex: 0, start: { toolUse: { toolUseId: 'r1', name: 'read' } } } } as ConverseStreamOutput;
        yield { contentBlockDelta: { contentBlockIndex: 0, delta: { toolUse: { input: '{}' } } } } as ConverseStreamOutput;
        yield { messageStop: { stopReason: 'tool_use' } } as ConverseStreamOutput;
      })(),
      (async function* () {
        yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text: 'OK' } } } as ConverseStreamOutput;
        yield { messageStop: { stopReason: 'end_turn' } } as ConverseStreamOutput;
      })(),
    ];
    const sent: string[] = [];
    await runAgent({
      modelId: 'global.openai.gpt-6.3-astra',
      system: '',
      turns: [{ role: 'user', text: 'Read it' }],
      tools: [cut],
      signal: new AbortController().signal,
      onText: () => {},
      onTool: () => {},
      send: (async (input: { messages?: Message[] }) => {
        sent.push(JSON.stringify(input.messages));
        return replies.shift()!;
      }) as never,
    });
    expect(sent[1]).toContain('pigeons \\ufffd'.replace('\\ufffd', '\uFFFD'));
    expect(LONE.test(sent[1]!)).toBe(false);
  });
});
