import { afterEach, describe, expect, it, vi } from 'vitest';

const net = { up: false };

vi.mock('../src/main/store/secrets', () => ({ loadAws: async () => ({ region: 'ap-south-2', accessKeyId: 'id', secretAccessKey: 'secret' }) }));
vi.mock('../src/main/providers/kodava', () => ({ kodavaStatus: async () => ({ available: false, note: 'off' }) }));
vi.mock('../src/main/providers/agents', () => ({ agentModels: () => [] }));
vi.mock('../src/main/bedrock/clients', () => ({
  controlClient: async () => ({
    send: async (cmd: { constructor: { name: string } }) => {
      if (!net.up) throw Object.assign(new Error('getaddrinfo ENOTFOUND bedrock.ap-south-2.amazonaws.com'), { code: 'ENOTFOUND' });
      if (cmd.constructor.name === 'ListInferenceProfilesCommand') {
        return { inferenceProfileSummaries: [{ inferenceProfileId: 'global.openai.gpt-6.3-astra', status: 'ACTIVE' }] };
      }
      return { modelSummaries: [] };
    },
  }),
}));

const { listModels, onModelListChanged, resetModelCache } = await import('../src/main/bedrock/catalog');

afterEach(() => {
  onModelListChanged(null);
  vi.useRealTimers();
});

describe('model list fetched offline', () => {
  it('is fetched again in the background until complete, and the window is told', async () => {
    vi.useFakeTimers();
    net.up = false;
    resetModelCache();
    let told = 0;
    onModelListChanged(() => told++);

    const offline = await listModels();
    expect(offline.some((m) => m.id === 'global.openai.gpt-6.3-astra')).toBe(false);

    // Still offline at the first retry: nothing changed, so the window is not told.
    await vi.advanceTimersByTimeAsync(31_000);
    expect(told).toBe(0);

    net.up = true;
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(told).toBe(1);
    expect((await listModels()).some((m) => m.id === 'global.openai.gpt-6.3-astra')).toBe(true);

    // Complete now: no more background fetches.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(told).toBe(1);
  });
});
