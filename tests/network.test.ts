import { describe, expect, it } from 'vitest';
import type { ConverseStreamOutput } from '@aws-sdk/client-bedrock-runtime';
import { isNetworkError, waitForNetwork } from '../src/main/agent/network';
import { runAgent } from '../src/main/agent/loop';

const offline = () => Object.assign(new Error('getaddrinfo ENOTFOUND bedrock-runtime.ap-south-2.amazonaws.com'), { code: 'ENOTFOUND' });

async function* reply(text: string): AsyncIterable<ConverseStreamOutput> {
  yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text } } } as ConverseStreamOutput;
  yield { messageStop: { stopReason: 'end_turn' } } as ConverseStreamOutput;
}

async function* cutOff(text: string): AsyncIterable<ConverseStreamOutput> {
  yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text } } } as ConverseStreamOutput;
  throw new Error('The pending stream has been canceled (caused by: getaddrinfo ENOTFOUND bedrock-runtime.ap-south-2.amazonaws.com)');
}

const base = (send: (...a: never[]) => Promise<AsyncIterable<ConverseStreamOutput>>, extra: Record<string, unknown> = {}) => ({
  modelId: 'test-model',
  system: 'sys',
  turns: [{ role: 'user' as const, text: 'hi' }],
  tools: [],
  signal: new AbortController().signal,
  onText: () => {},
  onTool: () => {},
  send: send as never,
  ...extra,
});

describe('lost connection', () => {
  it('tells network errors from other errors, causes included', () => {
    expect(isNetworkError(offline())).toBe(true);
    expect(isNetworkError(new Error('The pending stream has been canceled (caused by: x)'))).toBe(true);
    expect(isNetworkError(new Error('wrapped', { cause: Object.assign(new Error('x'), { code: 'EAI_AGAIN' }) }))).toBe(true);
    expect(isNetworkError(new Error('ValidationException: bad input'))).toBe(false);
    expect(isNetworkError(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8080'), { code: 'ECONNREFUSED' }))).toBe(false);
  });

  it('waits until the host resolves, and gives up after the limit', async () => {
    let calls = 0;
    const signal = new AbortController().signal;
    expect(await waitForNetwork({ signal, everyMs: 1, check: async () => ++calls >= 3 })).toBe(true);
    expect(calls).toBe(3);
    expect(await waitForNetwork({ signal, everyMs: 1, maxMs: 5, check: async () => false })).toBe(false);
  });

  it('stops waiting when the run is stopped', async () => {
    const ctl = new AbortController();
    const wait = waitForNetwork({ signal: ctl.signal, everyMs: 10_000, check: async () => false });
    ctl.abort();
    await expect(wait).rejects.toThrow('aborted');
  });

  it('a request that fails offline is sent again once the internet is back', async () => {
    let sends = 0;
    const states: boolean[] = [];
    let text = '';
    const result = await runAgent(
      base(
        async () => {
          if (++sends <= 2) throw offline();
          return reply('back online');
        },
        { online: async () => true, onOffline: (o: boolean) => states.push(o), onText: (d: string) => (text += d) },
      ) as never,
    );
    expect(sends).toBe(3);
    expect(text).toBe('back online');
    expect(states).toEqual([true, false, true, false]);
    expect(result).toBeTruthy();
  }, 20_000);

  it('a reply cut off by a lost connection is asked again on a new paragraph', async () => {
    let sends = 0;
    let text = '';
    await runAgent(
      base(async () => (++sends === 1 ? cutOff('half') : reply('whole answer')), { online: async () => true, onText: (d: string) => (text += d) }) as never,
    );
    expect(sends).toBe(2);
    expect(text).toBe('half\n\nwhole answer');
  }, 20_000);
});
