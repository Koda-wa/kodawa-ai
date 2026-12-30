import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/main/bedrock/clients', () => ({ runtimeClient: () => ({}) }));

import { toBedrockMessages } from '../src/main/providers/bedrock';
import { maskSecrets } from '@shared/mask';

describe('toBedrockMessages', () => {
  it('merges repeated roles, drops empty turns and starts with a user turn', () => {
    const out = toBedrockMessages([
      { role: 'assistant', text: 'leftover' },
      { role: 'user', text: 'hi' },
      { role: 'user', text: 'again' },
      { role: 'assistant', text: '' },
      { role: 'assistant', text: 'hello' },
    ]);
    expect(out.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(out[0]!.content).toEqual([{ text: 'hi' }, { text: 'again' }]);
  });
});

describe('maskSecrets', () => {
  it('hides key IDs, account IDs, secrets and bearer tokens', () => {
    const fakeKeyId = 'AKIA' + 'ABCDEFGHIJKLMNOP';
    const text = `User ${fakeKeyId} in account 123456789012, secret_access_key=${'x'.repeat(40)}, Bearer ${'t'.repeat(32)}`;
    const masked = maskSecrets(text);
    expect(masked).not.toContain(fakeKeyId);
    expect(masked).not.toContain('123456789012');
    expect(masked).not.toContain('x'.repeat(40));
    expect(masked).not.toContain('t'.repeat(32));
  });
});
