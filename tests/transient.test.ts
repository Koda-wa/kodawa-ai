import { describe, expect, it, vi } from 'vitest';
import type { ConverseStreamOutput } from '@aws-sdk/client-bedrock-runtime';

vi.mock('../src/main/bedrock/clients', () => ({ runtimeClient: () => ({}) }));

import { isTransientError, runAgent } from '../src/main/agent/loop';
import { explainBedrockError } from '../src/main/bedrock/retention';

const internal = () => Object.assign(new Error('Bedrock is unable to process your request.'), { name: 'InternalServerException' });

async function* answer(text: string): AsyncGenerator<ConverseStreamOutput> {
  yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text } } } as ConverseStreamOutput;
  yield { messageStop: { stopReason: 'end_turn' } } as ConverseStreamOutput;
}

/** A stream that fails before it says anything. */
const failsAtOnce = (): AsyncIterable<ConverseStreamOutput> => ({
  [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(internal()) }),
});

/** A stream that fails after part of the answer was shown. */
async function* failsHalfway(): AsyncGenerator<ConverseStreamOutput> {
  yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text: 'Half an ans' } } } as ConverseStreamOutput;
  throw internal();
}

const run = (send: (...a: unknown[]) => Promise<AsyncIterable<ConverseStreamOutput>>) => {
  let text = '';
  return runAgent({
    modelId: 'global.openai.gpt-6.3-astra',
    system: 's',
    turns: [{ role: 'user', text: 'hi' }],
    tools: [],
    signal: new AbortController().signal,
    onText: (d) => (text += d),
    onTool: () => {},
    send: send as never,
  }).then(() => text);
};

describe('temporary Bedrock errors', () => {
  it('knows which errors pass on a retry', () => {
    expect(isTransientError(internal())).toBe(true);
    expect(isTransientError(new Error('The provided request is not valid'))).toBe(true);
    expect(isTransientError(Object.assign(new Error('x'), { $metadata: { httpStatusCode: 503 } }))).toBe(true);
    expect(isTransientError(new Error('ValidationException: messages.0: unknown field'))).toBe(false);
  });

  it('retries a request that Bedrock could not process', async () => {
    const send = vi.fn().mockRejectedValueOnce(internal()).mockResolvedValueOnce(answer('Hello.'));
    expect(await run(send)).toBe('Hello.');
    expect(send).toHaveBeenCalledTimes(2);
  }, 10_000);

  it('retries when the error arrives in the stream before anything was shown', async () => {
    const send = vi.fn().mockResolvedValueOnce(failsAtOnce()).mockResolvedValueOnce(answer('Hello again.'));
    expect(await run(send)).toBe('Hello again.');
    expect(send).toHaveBeenCalledTimes(2);
  }, 10_000);

  it('does not repeat an answer that was already partly shown', async () => {
    const send = vi.fn().mockResolvedValueOnce(failsHalfway()).mockResolvedValueOnce(answer('never used'));
    await expect(run(send)).rejects.toThrow(/unable to process/);
    expect(send).toHaveBeenCalledTimes(1);
  }, 10_000);

  it('gives up after three tries with a message that says what to do', async () => {
    const send = vi.fn().mockRejectedValue(internal());
    await expect(run(send)).rejects.toThrow(/unable to process/);
    expect(send).toHaveBeenCalledTimes(3);
    expect(explainBedrockError('Bedrock is unable to process your request.')).toMatch(/temporary problem.*Send the message again/);
  }, 15_000);
});

import { imageFormat, mcpImages } from '../src/main/tools/images';

describe('tool image formats', () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d', 'hex');
  const jpeg = Buffer.from('ffd8ffe000104a46', 'hex');
  const gif = Buffer.from('GIF89a....', 'latin1');
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);
  const bmp = Buffer.from('BM6\0\0\0\0\0', 'latin1');

  it('reads the real format from the bytes, whatever the label says', () => {
    expect(imageFormat(png, 'image/jpeg')).toBe('png');
    expect(imageFormat(jpeg, 'image/png')).toBe('jpeg');
    expect(imageFormat(gif)).toBe('gif');
    expect(imageFormat(webp, 'image/png')).toBe('webp');
    expect(imageFormat(bmp, 'image/png')).toBeNull();
  });

  it('keeps readable images from MCP content and counts the rest', () => {
    const r = mcpImages([
      { type: 'text' },
      { type: 'image', data: webp.toString('base64'), mimeType: 'image/png' },
      { type: 'image', data: bmp.toString('base64'), mimeType: 'image/bmp' },
    ]);
    expect(r.images.map((i) => i.format)).toEqual(['webp']);
    expect(r.skipped).toBe(1);
  });
});

describe('models that refuse images in tool results', () => {
  it('describes the image in text and asks again', async () => {
    const shot = {
      name: 'desktop_Screenshot',
      title: 'Screenshot',
      description: 'Screenshot',
      inputSchema: { type: 'object' as const, properties: {} },
      summarize: () => 'Screenshot',
      run: async () => ({ text: 'Screenshot taken', images: [{ format: 'png' as const, bytes: Buffer.from('89504e470d0a1a0a', 'hex') }] }),
    };
    const sent: string[] = [];
    const send = vi.fn(async (input: { messages?: Array<{ content?: Array<{ toolResult?: { content?: Array<{ image?: unknown; text?: string }> } }> }> }) => {
      const results = (input.messages ?? []).flatMap((m) => m.content ?? []).flatMap((b) => b.toolResult?.content ?? []);
      sent.push(results.map((c) => (c.image ? 'image' : c.text)).join('|'));
      if (send.mock.calls.length === 1) {
        return (async function* () {
          yield { contentBlockStart: { contentBlockIndex: 0, start: { toolUse: { toolUseId: 't1', name: 'desktop_Screenshot' } } } } as ConverseStreamOutput;
          yield { contentBlockDelta: { contentBlockIndex: 0, delta: { toolUse: { input: '{}' } } } } as ConverseStreamOutput;
          yield { messageStop: { stopReason: 'tool_use' } } as ConverseStreamOutput;
        })();
      }
      if (results.some((c) => c.image)) {
        throw Object.assign(new Error("This model doesn't support the image field for user messages. Remove image and try again."), { name: 'ValidationException' });
      }
      return answer('I cannot see images, so I used the text.');
    });
    let text = '';
    await runAgent({
      modelId: 'test.no-vision-model',
      system: 's',
      turns: [{ role: 'user', text: 'what is on my screen' }],
      tools: [shot],
      signal: new AbortController().signal,
      onText: (d) => (text += d),
      onTool: () => {},
      send: send as never,
    });
    expect(text).toContain('I cannot see images');
    expect(sent).toEqual(['', 'Screenshot taken|image', expect.stringContaining('Screenshot taken|(an image was shown to the user')]);
  });
});

describe('images read for a model that cannot see them', () => {
  it('hands the model a reading of the screenshot and counts its tokens', async () => {
    const shot = {
      name: 'desktop_Screenshot',
      title: 'Desktop: Screenshot',
      description: 'Screenshot',
      inputSchema: { type: 'object' as const, properties: {} },
      summarize: () => 'Screenshot',
      run: async () => ({ text: 'Screenshot taken', images: [{ format: 'png' as const, bytes: Buffer.from('89504e470d0a1a0a', 'hex') }] }),
    };
    const seen: string[] = [];
    const send = vi.fn(async (input: { messages?: Array<{ content?: Array<{ toolResult?: { content?: Array<{ image?: unknown; text?: string }> } }> }> }) => {
      const results = (input.messages ?? []).flatMap((m) => m.content ?? []).flatMap((b) => b.toolResult?.content ?? []);
      seen.push(results.map((c) => (c.image ? 'image' : c.text)).join('|'));
      if (send.mock.calls.length === 1) {
        return (async function* () {
          yield { contentBlockStart: { contentBlockIndex: 0, start: { toolUse: { toolUseId: 't1', name: 'desktop_Screenshot' } } } } as ConverseStreamOutput;
          yield { contentBlockDelta: { contentBlockIndex: 0, delta: { toolUse: { input: '{}' } } } } as ConverseStreamOutput;
          yield { messageStop: { stopReason: 'tool_use' } } as ConverseStreamOutput;
        })();
      }
      return answer('Zen shows kodawa.dev.');
    });
    const readImages = vi.fn(async (_images: unknown, context: { question: string; tool: string }) => ({
      text: `Zen browser, tab "Kodawa", address kodawa.dev (asked: ${context.question})`,
      reader: 'Claude Sonnet 5.5',
      usage: { inputTokens: 1600, outputTokens: 120, cacheReadTokens: 0, cacheWriteTokens: 0 },
    }));
    const r = await runAgent({
      modelId: 'global.openai.gpt-6.3-astra',
      system: 's',
      turns: [{ role: 'user', text: 'which page is open in zen' }],
      tools: [shot],
      vision: false,
      readImages,
      signal: new AbortController().signal,
      onText: () => {},
      onTool: () => {},
      send: send as never,
    });
    expect(readImages).toHaveBeenCalledTimes(1);
    expect(seen[1]).toContain('Claude Sonnet 5.5 read it for you');
    expect(seen[1]).toContain('address kodawa.dev (asked: which page is open in zen)');
    expect(seen[1]).not.toContain('image|');
    expect(r.inputTokens).toBeGreaterThanOrEqual(1600);
  });
});

