import { describe, expect, it } from 'vitest';
import { buildCatalog, KODAVA_LOCAL_ID, prettyLabel } from '@shared/models';

const PROFILES = [
  'global.anthropic.claude-sonnet-5-5',
  'global.openai.gpt-6.2-astra',
  'global.cohere.embed-v4:0',
  'global.twelvelabs.pegasus-1-5-v1:0',
  'in.anthropic.claude-opus-5',
  'global.anthropic.claude-opus-5',
  'global.anthropic.claude-opus-5-5',
  'global.anthropic.claude-opus-5-6',
  'global.xai.grok-4.7',
  'in.openai.gpt-5.6-luna',
  'global.openai.gpt-6.3-astra',
  'global.anthropic.claude-haiku-4-5-20251001-v1:0',
];

describe('buildCatalog', () => {
  const models = buildCatalog(PROFILES, { available: false, note: 'off' });

  it('pins GPT-6.3-astra, Claude Opus 5.6 and Kodava at the top, in that order', () => {
    expect(models.slice(0, 3).map((m) => m.id)).toEqual([
      'global.openai.gpt-6.3-astra',
      'global.anthropic.claude-opus-5-6',
      KODAVA_LOCAL_ID,
    ]);
    expect(models.slice(0, 3).every((m) => m.pinned)).toBe(true);
  });

  it('drops embedding and video models', () => {
    expect(models.some((m) => /embed|pegasus/.test(m.id))).toBe(false);
  });

  it('keeps one entry per model and prefers the global profile', () => {
    const opus5 = models.filter((m) => m.label === 'Claude Opus 5');
    expect(opus5).toHaveLength(1);
    expect(opus5[0]!.id).toBe('global.anthropic.claude-opus-5');
    expect(models.some((m) => m.id === 'in.openai.gpt-5.6-luna')).toBe(true);
  });

  it('marks the local model and its availability', () => {
    const k = models.find((m) => m.id === KODAVA_LOCAL_ID)!;
    expect(k.local).toBe(true);
    expect(k.available).toBe(false);
    expect(k.note).toBe('off');
  });

  it('orders the rest by provider, newest first', () => {
    const rest = models.slice(3).map((m) => m.label);
    expect(rest.indexOf('GPT-6.2 Astra')).toBeLessThan(rest.indexOf('GPT-5.6 Luna'));
    expect(rest.indexOf('GPT-5.6 Luna')).toBeLessThan(rest.indexOf('Claude Sonnet 5.5'));
    expect(rest.indexOf('Claude Sonnet 5.5')).toBeLessThan(rest.indexOf('Claude Haiku 4.5'));
    expect(rest.indexOf('Claude Haiku 4.5')).toBeLessThan(rest.indexOf('Grok 4.7'));
  });
});

describe('prettyLabel', () => {
  it.each([
    ['global.openai.gpt-6.3-astra', 'GPT-6.3 Astra'],
    ['global.anthropic.claude-opus-5-5', 'Claude Opus 5.5'],
    ['global.anthropic.claude-opus-5-6', 'Claude Opus 5.6'],
    ['global.anthropic.claude-sonnet-5-6', 'Claude Sonnet 5.6'],
    ['global.moonshotai.kimi-k3.1', 'Kimi K3.1'],
    ['global.zai.glm-5.4', 'GLM 5.4'],
    ['global.anthropic.claude-haiku-4-5-20251001-v1:0', 'Claude Haiku 4.5'],
    ['global.moonshotai.kimi-k3.1', 'Kimi K3.1'],
    ['global.zai.glm-5.4', 'GLM 5.4'],
    ['global.openai.gpt-5.5', 'GPT-5.5'],
  ])('%s -> %s', (id, label) => expect(prettyLabel(id)).toBe(label));
});
