import { describe, expect, it, vi } from 'vitest';
import type { ConverseStreamOutput } from '@aws-sdk/client-bedrock-runtime';

vi.mock('../src/main/bedrock/clients', () => ({ runtimeClient: () => ({}) }));

import { runAgent } from '../src/main/agent/loop';
import type { Tool, ToolGroup } from '../src/main/tools/types';

const tool = (name: string): Tool => ({
  name,
  title: name,
  description: `Does ${name}`,
  inputSchema: { type: 'object', properties: {} },
  summarize: () => name,
  run: async () => ({ text: `${name} ran` }),
});

async function* call(name: string, input: object, id: string) {
  yield { contentBlockStart: { contentBlockIndex: 0, start: { toolUse: { toolUseId: id, name } } } } as ConverseStreamOutput;
  yield { contentBlockDelta: { contentBlockIndex: 0, delta: { toolUse: { input: JSON.stringify(input) } } } } as ConverseStreamOutput;
  yield { messageStop: { stopReason: 'tool_use' } } as ConverseStreamOutput;
}
async function* say(text: string) {
  yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text } } } as ConverseStreamOutput;
  yield { messageStop: { stopReason: 'end_turn' } } as ConverseStreamOutput;
}

describe('apps whose tools load on demand', () => {
  it('sends only their names until the model loads one, and loads an app when its tool is called directly', async () => {
    const groups: ToolGroup[] = [
      { id: 'soundcraft', title: 'SoundCraft', summary: '2 tools: list_commands, execute.', tools: [tool('soundcraft_list_commands'), tool('soundcraft_execute')] },
      { id: 'fl-studio', title: 'FL Studio', summary: '1 tool: fl_ping.', tools: [tool('fl_studio_fl_ping')] },
    ];
    const offered: string[][] = [];
    const replies = [
      call('tools_load', { app: 'soundcraft' }, 't1'),
      call('soundcraft_list_commands', {}, 't2'),
      call('fl_studio_fl_ping', {}, 't3'),
      say('Done.'),
    ];
    const send = vi.fn(async (input: { toolConfig?: { tools?: Array<{ toolSpec?: { name?: string } }> } }) => {
      offered.push((input.toolConfig?.tools ?? []).map((t) => t.toolSpec?.name ?? ''));
      return replies.shift()!;
    });
    const results: string[] = [];
    await runAgent({
      modelId: 'global.openai.gpt-6.3-astra',
      system: '',
      turns: [{ role: 'user', text: 'Make a beat' }],
      tools: [tool('files_read')],
      toolGroups: groups,
      signal: new AbortController().signal,
      onText: () => {},
      onTool: (e) => {
        if (e.status === 'done') results.push(e.name);
      },
      send: send as never,
    });
    // First request: the run's own tools and the loader, no app tools.
    expect(offered[0]).toEqual(['files_read', 'tools_load']);
    // After loading SoundCraft, its tools are offered.
    expect(offered[1]).toEqual(['files_read', 'tools_load', 'soundcraft_list_commands', 'soundcraft_execute']);
    // FL Studio's tool was called directly: it ran, and FL Studio is offered from then on.
    expect(offered[3]).toEqual(['files_read', 'tools_load', 'soundcraft_list_commands', 'soundcraft_execute', 'fl_studio_fl_ping']);
    expect(results).toEqual(['tools_load', 'soundcraft_list_commands', 'fl_studio_fl_ping']);
  });

  it('lists every app in the loader, so the model knows what it can load', async () => {
    let description = '';
    const send = vi.fn(async (input: { toolConfig?: { tools?: Array<{ toolSpec?: { name?: string; description?: string } }> } }) => {
      description = input.toolConfig?.tools?.find((t) => t.toolSpec?.name === 'tools_load')?.toolSpec?.description ?? '';
      return say('ok');
    });
    await runAgent({
      modelId: 'm',
      system: '',
      turns: [{ role: 'user', text: 'hi' }],
      tools: [],
      toolGroups: [{ id: 'filmcraft', title: 'FilmCraft', summary: '30 tools: timeline_add, render.', tools: [tool('filmcraft_render')] }],
      signal: new AbortController().signal,
      onText: () => {},
      onTool: () => {},
      send: send as never,
    });
    expect(description).toContain('- filmcraft: FilmCraft. 30 tools: timeline_add, render.');
  });
});
