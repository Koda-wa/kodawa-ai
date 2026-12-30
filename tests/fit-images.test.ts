import { describe, expect, it } from 'vitest';
import type { Message } from '@aws-sdk/client-bedrock-runtime';
import { fitImages, IMAGE_TOO_LARGE, type Resize } from '../src/main/agent/fit-images';

// A pretend scaler: byte length stands in for the longest side.
const resize: Resize = (bytes, longSide) => (bytes.length > longSide ? { format: 'jpeg', bytes: new Uint8Array(longSide) } : null);

describe('pictures in the conversation', () => {
  it('are scaled down in user turns and tool results, once each', () => {
    const big = new Uint8Array(4000);
    const small = new Uint8Array(800);
    const messages: Message[] = [
      { role: 'user', content: [{ image: { format: 'png', source: { bytes: big } } }, { text: 'see' }] },
      { role: 'assistant', content: [{ toolUse: { toolUseId: 't', name: 'shot', input: {} } }] },
      { role: 'user', content: [{ toolResult: { toolUseId: 't', content: [{ text: 'ok' }, { image: { format: 'png', source: { bytes: new Uint8Array(3200) } } }, { image: { format: 'png', source: { bytes: small } } }] } }] },
    ];
    expect(fitImages(messages, resize, 1568)).toBe(2);
    expect(messages[0]!.content![0]!.image!.source!.bytes!.length).toBe(1568);
    expect(messages[0]!.content![0]!.image!.format).toBe('jpeg');
    expect(messages[2]!.content![0]!.toolResult!.content![1]!.image!.source!.bytes!.length).toBe(1568);
    expect(messages[2]!.content![0]!.toolResult!.content![2]!.image!.source!.bytes).toBe(small);
    // Already fitted: nothing changes on the next request.
    expect(fitImages(messages, resize, 1568)).toBe(0);
    // After a refusal everything goes smaller.
    expect(fitImages(messages, resize, 1000)).toBe(2);
  });

  it('recognises Bedrock refusing a picture size', () => {
    expect(IMAGE_TOO_LARGE.test('messages.110.content.3.image.source.base64.data: At least one of the image dimensions exceed max allowed size for many-image requests: 3000 pixels')).toBe(true);
    expect(IMAGE_TOO_LARGE.test('The provided request is not valid')).toBe(false);
  });
});
