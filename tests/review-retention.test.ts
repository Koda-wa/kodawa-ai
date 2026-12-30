import { describe, expect, it, vi } from 'vitest';
import type { ConverseStreamOutput } from '@aws-sdk/client-bedrock-runtime';

vi.mock('../src/main/bedrock/clients', () => ({ runtimeClient: () => ({}) }));

import { runAgent } from '../src/main/agent/loop';

async function* say(text: string) {
  yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text } } } as ConverseStreamOutput;
  yield { messageStop: { stopReason: 'end_turn' } } as ConverseStreamOutput;
}

const REFUSED = Object.assign(new Error("The model returned the following errors: data retention mode 'default' is not available for this model"), {
  name: 'ValidationException',
});

function agent(reviewProject?: (id: string) => Promise<string | undefined>) {
  const projects: Array<string | undefined> = [];
  const send = vi.fn(async (input: { projectIdentifier?: string }) => {
    projects.push(input.projectIdentifier);
    if (!input.projectIdentifier) throw REFUSED;
    return say('OK');
  });
  let text = '';
  const run = runAgent({
    modelId: 'global.anthropic.claude-opus-9-9',
    system: '',
    turns: [{ role: 'user', text: 'Hi' }],
    tools: [],
    signal: new AbortController().signal,
    onText: (t) => (text += t),
    onTool: () => {},
    ...(reviewProject ? { reviewProject } : {}),
    send: send as never,
  });
  return { run, projects, text: () => text };
}

describe('models that need AWS review retention', () => {
  it('are sent again through the review project when Bedrock refuses them', async () => {
    const asked: string[] = [];
    const a = agent(async (id) => {
      asked.push(id);
      return 'proj-review';
    });
    await a.run;
    expect(asked).toEqual(['global.anthropic.claude-opus-9-9']);
    expect(a.projects).toEqual([undefined, 'proj-review']);
    expect(a.text()).toBe('OK');
  });

  it('report the refusal when the user has not allowed such models', async () => {
    const a = agent(async () => undefined);
    await expect(a.run).rejects.toThrow(/data retention mode/);
    expect(a.projects).toEqual([undefined]);
  });
});
