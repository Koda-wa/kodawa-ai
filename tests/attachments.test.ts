import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ConverseStreamOutput, Message } from '@aws-sdk/client-bedrock-runtime';

const saved: string[] = [];
vi.mock('electron', () => ({
  // A 100x80 picture that re-encodes to small files.
  nativeImage: {
    createFromBuffer: () => ({
      getSize: () => ({ width: 100, height: 80 }),
      resize: () => ({ toPNG: () => Buffer.from('png'), toJPEG: () => Buffer.from('jpeg') }),
      toPNG: () => Buffer.from('png'),
      toJPEG: () => Buffer.from('jpeg'),
    }),
  },
}));
vi.mock('../src/main/store/images', () => ({
  saveImage: (_bytes: Uint8Array, format: string) => {
    const url = `kodawa-img://${String(saved.length).padStart(8, '0')}-0000-0000-0000-000000000000.${format}`;
    saved.push(url);
    return { url, file: '' };
  },
}));
vi.mock('../src/main/bedrock/clients', () => ({ runtimeClient: () => ({}) }));

import { saveAttachments } from '../src/main/attachments';
import { ONLY_IMAGES, toBedrockMessages } from '../src/main/providers/bedrock';
import { runAgent } from '../src/main/agent/loop';
import { Parts } from '../src/renderer/src/Parts';
import { isLong } from '../src/renderer/src/Fold';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const img = { format: 'png' as const, bytes: PNG };

async function* say(text: string) {
  yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text } } } as ConverseStreamOutput;
  yield { messageStop: { stopReason: 'end_turn' } } as ConverseStreamOutput;
}

describe('attached pictures', () => {
  it('go before the words in a user turn, and a picture alone still gets a line of text', () => {
    const out = toBedrockMessages([
      { role: 'user', text: 'What colour is this?', images: [img] },
      { role: 'assistant', text: 'Red.', images: [img] },
      { role: 'user', text: '  ', images: [img, img] },
    ]);
    expect(out[0]!.content!.map((b) => Object.keys(b)[0])).toEqual(['image', 'text']);
    expect(out[1]!.content).toEqual([{ text: 'Red.' }]);
    expect(out[2]!.content!.map((b) => Object.keys(b)[0])).toEqual(['image', 'image', 'text']);
    expect(out[2]!.content![2]).toEqual({ text: ONLY_IMAGES });
  });

  it('are checked before any is saved, and saved in order', () => {
    saved.length = 0;
    expect(() => saveAttachments([PNG, new Uint8Array([1, 2, 3])])).toThrow(/Image 2 is not a PNG, JPEG, GIF or WebP/);
    expect(saved).toHaveLength(0);
    expect(() => saveAttachments(Array.from({ length: 9 }, () => PNG))).toThrow(/At most 8 images/);
    const urls = saveAttachments([PNG, PNG]);
    expect(urls).toHaveLength(2);
    expect(urls[0]).toMatch(/^kodawa-img:\/\/.+\.png$/);
    expect(saved).toEqual(urls);
  });

  it('reach a model that sees as images, and a model that cannot see as a reading', async () => {
    const sent: Message[][] = [];
    const send = vi.fn(async (input: { messages?: Message[] }) => {
      sent.push(structuredClone(input.messages ?? []));
      return say('It is red.');
    });
    const readImages = vi.fn(async () => ({ text: 'A plain red square.', reader: 'Claude Sonnet 5.5', usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 } }));
    const base = { system: '', tools: [], onText: () => {}, onTool: () => {}, send: send as never, readImages };
    const turns = [{ role: 'user' as const, text: 'What colour?', images: [img] }];

    await runAgent({ ...base, modelId: 'global.anthropic.claude-sonnet-5-5', turns, signal: new AbortController().signal });
    expect(sent[0]![0]!.content!.some((b) => b.image)).toBe(true);
    expect(readImages).not.toHaveBeenCalled();

    await runAgent({ ...base, modelId: 'global.openai.gpt-6.3-astra', turns, signal: new AbortController().signal });
    const blind = sent[1]![0]!.content!;
    expect(blind.some((b) => b.image)).toBe(false);
    expect(blind[0]!.text).toContain('The user attached an image.');
    expect(blind[0]!.text).toContain('A plain red square.');
    expect(blind[1]).toEqual({ text: 'What colour?' });
    expect(readImages).toHaveBeenCalledTimes(1);
    expect((readImages.mock.calls[0] as unknown as [unknown, { fromUser?: boolean }])[1].fromUser).toBe(true);
  });

  it('show in the message, and a long paste folds', () => {
    const out = renderToStaticMarkup(createElement(Parts, { parts: [{ type: 'image', src: 'kodawa-img://a.png' }, { type: 'text', text: 'This one' }] }));
    expect(out).toContain('class="msg-images"');
    expect(out).toContain('src="kodawa-img://a.png"');
    expect(out.indexOf('msg-images')).toBeLessThan(out.indexOf('This one'));
    expect(isLong('short question')).toBe(false);
    expect(isLong('x'.repeat(5000))).toBe(true);
    expect(isLong(Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n'))).toBe(true);
  });
});
