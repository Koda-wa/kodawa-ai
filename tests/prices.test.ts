import { describe, expect, it } from 'vitest';
import { costOf, formatUsd, priceFor } from '../src/shared/prices';

describe('prices', () => {
  it('matches Bedrock profile IDs to the AWS price list', () => {
    expect(priceFor('global.openai.gpt-6.3-astra')).toEqual({ in: 8, out: 40 });
    expect(priceFor('global.anthropic.claude-opus-5-5')).toEqual({ in: 4, out: 20 });
    expect(priceFor('global.anthropic.claude-opus-5-6')).toEqual({ in: 4, out: 20 });
    expect(priceFor('global.anthropic.claude-sonnet-5-6')).toEqual({ in: 2, out: 10 });
    expect(priceFor('global.anthropic.claude-sonnet-4-6')).toEqual({ in: 3, out: 15 });
    expect(priceFor('global.anthropic.claude-haiku-5-5')).toEqual({ in: 0.1, out: 0.5 });
    expect(priceFor('global.xai.grok-4.7')).toEqual({ in: 2, out: 6 });
  });
  it('is free for the local model and imported chats, unknown for unlisted models', () => {
    expect(costOf('kodava-local', 1000, 1000)).toBe(0);
    expect(costOf('imported:codex', 1000, 1000)).toBe(0);
    expect(priceFor('global.zai.glm-5.4')).toBeNull();
  });
  it('computes and formats a cost', () => {
    // 6879 in + 102 out on Opus 5.5 = 0.027516 + 0.00204
    expect(costOf('global.anthropic.claude-opus-5-5', 6879, 102)).toBeCloseTo(0.029556, 6);
    expect(formatUsd(0.029556)).toBe('$0.03');
    expect(formatUsd(0.0012)).toBe('$0.0012');
  });
});
