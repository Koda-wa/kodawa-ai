import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const settings = new Map<string, string>();
vi.mock('../src/main/store/db', () => ({ getSetting: (k: string) => settings.get(k) ?? null, setSetting: (k: string, v: string) => settings.set(k, v) }));

import { AGENT_APPS, agentApps, agentModels, earlier, modeFor, runAgentApp, setAgentHidden } from '../src/main/providers/agents';
import type { ToolEvent } from '../src/main/agent/loop';

AGENT_APPS.push({ id: 'fake', name: 'Fake Agent', account: 'test account', commands: [process.execPath], args: [path.join(__dirname, 'fixtures', 'fake-acp-agent.cjs')], login: [], site: '', missing: '' });

describe('agent apps', () => {
  it('picks the app mode for the chat permission mode', () => {
    expect(modeFor('full', ['default', 'accept-edits', 'auto'])).toBe('auto');
    expect(modeFor('edits', ['default', 'accept-edits'])).toBe('accept-edits');
    expect(modeFor('ask', ['default'])).toBe('default');
    expect(modeFor('full', ['default'])).toBeNull();
  });

  it('hands a new session what was said before', () => {
    expect(earlier([{ role: 'user', text: 'hi' }])).toBe('');
    const e = earlier([{ role: 'user', text: 'first' }, { role: 'assistant', text: 'reply' }, { role: 'user', text: 'now' }]);
    expect(e).toContain('User: first');
    expect(e).toContain('Assistant: reply');
    expect(e).not.toContain('now');
  });

  it('finds a signed-in app and lists its models for the picker', async () => {
    const list = await agentApps(true);
    const fake = list.find((a) => a.id === 'fake')!;
    expect(fake).toMatchObject({ installed: true, signedIn: true, models: [{ id: 'fast', name: 'Fast model' }] });
    expect(agentModels().find((m) => m.id === 'agent:fake:fast')).toMatchObject({ label: 'Fast model', provider: 'Fake Agent' });
  }, 30_000);

  it('runs an answer: tool steps, a permission question with buttons, streamed text and tokens', async () => {
    const events: ToolEvent[] = [];
    let text = '';
    const usage: unknown[] = [];
    const r = await runAgentApp({
      modelId: 'agent:fake:fast',
      system: '',
      chatId: 'c1',
      mode: 'ask',
      turns: [{ role: 'user', text: 'earlier' }, { role: 'assistant', text: 'ok' }, { role: 'user', text: 'please run the tests' }],
      tools: [],
      signal: new AbortController().signal,
      onText: (t) => (text += t),
      onTool: (e) => events.push(structuredClone(e)),
      onUsage: (u) => usage.push(u),
      answer: async (e) => (e.ask?.options[0]?.label ?? null),
    });
    expect(events.map((e) => `${e.title}:${e.status}`)).toEqual(['Read note.txt:running', 'Read note.txt:done', 'Permission:waiting', 'Permission:done']);
    expect(events[2]!.ask).toEqual({ question: 'Fake Agent wants to: Run npm test', options: [{ label: 'Allow once' }, { label: 'Reject' }] });
    expect(text).toBe('picked yes; heard: please run the tests');
    expect(usage).toEqual([{ inputTokens: 100, outputTokens: 8, cacheReadTokens: 20, cacheWriteTokens: 0 }]);
    expect(r.stopReason).toBe('end_turn');
  }, 30_000);

  it('allows on its own in Full access', async () => {
    let text = '';
    await runAgentApp({
      modelId: 'agent:fake:fast', system: '', chatId: 'c2', mode: 'full', turns: [{ role: 'user', text: 'go' }], tools: [],
      signal: new AbortController().signal, onText: (t) => (text += t), onTool: () => {}, answer: async () => 'Reject',
    });
    expect(text).toContain('picked yes');
  }, 30_000);
});

describe('hiding an agent app', () => {
  it('takes its models out of the model menu and brings them back', () => {
    settings.set('agents.models', JSON.stringify({ antigravity: [{ id: 'gemini-helium-high', name: 'Gemini Helium (High)' }] }));
    expect(agentModels().map((m) => m.id)).toEqual(['agent:antigravity:gemini-helium-high']);
    setAgentHidden('antigravity', true);
    expect(agentModels()).toEqual([]);
    setAgentHidden('antigravity', false);
    expect(agentModels()).toHaveLength(1);
  });
});
