import { beforeEach, describe, expect, it, vi } from 'vitest';

let impl: () => Promise<unknown> = async () => ({});
let calls = 0;
const send = () => {
  calls++;
  return impl();
};
vi.mock('../src/main/bedrock/clients', () => ({ controlClient: async () => ({ send }) }));
vi.mock('../src/main/store/db', () => ({ getSetting: () => null, setSetting: () => undefined }));
vi.mock('../src/main/store/secrets', () => ({ loadAws: async () => ({ region: 'ap-south-2' }) }));

import { projectFor } from '../src/main/bedrock/retention';

const OPUS = 'global.anthropic.claude-opus-5-6';
const FOUND = { projectSummaries: [{ name: 'kodawa-fable', id: 'proj-1', dataRetention: { mode: 'aws_review' } }] };
const offline = async () => {
  throw new Error('getaddrinfo ENOTFOUND');
};

describe('the review project lookup', () => {
  beforeEach(() => {
    calls = 0;
  });

  it('does not remember a lookup that failed, and keeps a project it found before', async () => {
    impl = offline;
    // Offline at first: no project yet, and nothing remembered.
    expect(await projectFor(OPUS)).toBeUndefined();
    impl = async () => FOUND;
    // Back online: the next request looks again instead of waiting ten minutes.
    expect(await projectFor(OPUS)).toBe('proj-1');
    // Offline again on a fresh lookup: the project found before is still used.
    impl = offline;
    expect(await projectFor(OPUS, true)).toBe('proj-1');
  }, 15_000);

  it('retries a lookup that failed once before giving up', async () => {
    let n = 0;
    impl = () => (n++ === 0 ? offline() : Promise.resolve(FOUND));
    expect(await projectFor(OPUS, true)).toBe('proj-1');
    expect(calls).toBe(2);
  });

  it('is not used for models that need no review', async () => {
    expect(await projectFor('global.openai.gpt-6.3-astra')).toBeUndefined();
    expect(calls).toBe(0);
  });
});
