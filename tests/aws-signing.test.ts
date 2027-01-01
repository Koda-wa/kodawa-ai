import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/main/store/secrets', () => ({ loadAws: async () => ({ region: 'ap-south-2', accessKeyId: 'id', secretAccessKey: 'secret' }) }));

const { controlClient, runtimeClient, signWith } = await import('../src/main/bedrock/clients');

describe('AWS signing', () => {
  it('signs with the saved keys even when a Bedrock API key is in the environment', async () => {
    process.env.AWS_BEARER_TOKEN_BEDROCK = 'not-a-real-token';
    try {
      expect(signWith({ region: 'ap-south-2', accessKeyId: 'id', secretAccessKey: 'secret' }).authSchemePreference).toEqual(['sigv4']);
      for (const client of [await controlClient(), await runtimeClient()]) {
        const pref = client.config.authSchemePreference;
        expect(typeof pref === 'function' ? await pref() : pref).toEqual(['sigv4']);
      }
    } finally {
      delete process.env.AWS_BEARER_TOKEN_BEDROCK;
    }
  });
});
