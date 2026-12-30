import { describe, expect, it, vi } from 'vitest';
import type { ConverseStreamOutput, Message } from '@aws-sdk/client-bedrock-runtime';

vi.mock('../src/main/bedrock/clients', () => ({ runtimeClient: () => ({}) }));

import { runAgent, type ToolEvent } from '../src/main/agent/loop';
import { askTools } from '../src/main/tools/ask-tools';
import type { Tool } from '../src/main/tools/types';

async function* call(name: string, input: object, id: string) {
  yield { contentBlockStart: { contentBlockIndex: 0, start: { toolUse: { toolUseId: id, name } } } } as ConverseStreamOutput;
  yield { contentBlockDelta: { contentBlockIndex: 0, delta: { toolUse: { input: JSON.stringify(input) } } } } as ConverseStreamOutput;
  yield { messageStop: { stopReason: 'tool_use' } } as ConverseStreamOutput;
}
async function* say(text: string) {
  yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text } } } as ConverseStreamOutput;
  yield { messageStop: { stopReason: 'end_turn' } } as ConverseStreamOutput;
}
const wait: Tool = { name: 'wait', title: 'Wait', description: 'Wait', inputSchema: { type: 'object', properties: {} }, summarize: () => 'Waited', run: async () => ({ text: 'waited' }) };
const PNG = { format: 'png' as const, bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) };

describe('questions with buttons', () => {
  it('show the question and options, wait for the answer, and hand it to the model', async () => {
    const sent: Message[][] = [];
    const replies = [call('ask_user', { question: 'Which theme?', options: [{ label: 'Dark', description: 'Easy on the eyes' }, { label: 'Light' }] }, 'q1'), say('Going dark.')];
    const send = vi.fn(async (input: { messages?: Message[] }) => {
      sent.push(structuredClone(input.messages ?? []));
      return replies.shift()!;
    });
    const events: ToolEvent[] = [];
    let asked: ToolEvent | null = null;
    await runAgent({
      modelId: 'global.openai.gpt-6.3-astra',
      system: '',
      turns: [{ role: 'user', text: 'Change the theme' }],
      tools: askTools(),
      signal: new AbortController().signal,
      onText: () => {},
      onTool: (e) => events.push(structuredClone(e)),
      answer: async (e) => {
        asked = e;
        return 'Dark';
      },
      send: send as never,
    });
    expect(asked!.ask).toEqual({ question: 'Which theme?', options: [{ label: 'Dark', description: 'Easy on the eyes' }, { label: 'Light' }], multi: false });
    expect(events.map((e) => e.status)).toEqual(['running', 'waiting', 'running', 'done']);
    expect(events.at(-1)!.detail).toBe('Dark');
    const result = sent[1]!.at(-1)!.content![0]!.toolResult!.content![0]!.text;
    expect(result).toBe('The user answered: Dark');
  });

  it('are refused where nobody can answer, so the model decides itself', async () => {
    const r = await askTools()[0]!.run({ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }, { signal: new AbortController().signal });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('Decide yourself');
  });
});

describe('pictures sent while the answer is made', () => {
  async function late(modelId: string) {
    const sent: Message[][] = [];
    const replies = [call('wait', {}, 'w1'), say('It is red.')];
    const send = vi.fn(async (input: { messages?: Message[] }) => {
      sent.push(structuredClone(input.messages ?? []));
      return replies.shift()!;
    });
    let given = false;
    const readImages = vi.fn(async () => ({ text: 'A red square.', reader: 'Claude Sonnet 5.5', usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } }));
    await runAgent({
      modelId,
      system: '',
      turns: [{ role: 'user', text: 'Work on it' }],
      tools: [wait],
      signal: new AbortController().signal,
      onText: () => {},
      onTool: () => {},
      takeMessages: () => {
        if (given) return [];
        given = true;
        return [{ text: 'And what colour is this?', images: [PNG] }];
      },
      readImages,
      send: send as never,
    });
    return { content: sent[1]!.at(-1)!.content!, readImages };
  }

  it('reach a model that sees as images, next to the tool results', async () => {
    const { content, readImages } = await late('global.anthropic.claude-sonnet-5-5');
    // The app adds a prompt cache point for Claude; it is not part of the message.
    expect(content.map((b) => Object.keys(b)[0]).filter((k) => k !== 'cachePoint')).toEqual(['toolResult', 'text', 'image']);
    expect(content[1]!.text).toContain('And what colour is this?');
    expect(readImages).not.toHaveBeenCalled();
  });

  it('reach GPT-6.3 Astra as a reading', async () => {
    const { content, readImages } = await late('global.openai.gpt-6.3-astra');
    expect(content.some((b) => b.image)).toBe(false);
    expect(content.map((b) => b.text ?? '').join(' ')).toContain('A red square.');
    expect(readImages).toHaveBeenCalledTimes(1);
  });
});
