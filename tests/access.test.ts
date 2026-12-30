import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ConverseStreamOutput } from '@aws-sdk/client-bedrock-runtime';

vi.mock('electron', () => ({ app: { getPath: () => '' } }));
vi.mock('../src/main/bedrock/clients', () => ({ runtimeClient: () => ({}) }));

import { effortFields, maxTokensFor, supportsEffort } from '../src/shared/modes';
import { needsApproval, runAgent, type ToolEvent } from '../src/main/agent/loop';
import { agentTools } from '../src/main/tools/agents-tools';
import { filesTools, searchFiles } from '../src/main/tools/files-tools';
import { maskForModel } from '../src/shared/mask';
import { runElevated, runPowerShell, shellTools, tidyOutput } from '../src/main/tools/shell-tools';
import { parseSkill } from '../src/main/skills';
import { parseProfile } from '../src/main/importers/profile';
import type { Tool } from '../src/main/tools/types';

// Made-up keys, split so secret scanners do not take them for real ones.
const FAKE_KEY_ID = ['AKIA', 'ABCDEFGHIJKLMNOP'].join('');
const FAKE_SECRET = ['abcdEFGHijklMNOP', 'qrstUVWXyz0123456789/+AB'].join('');

const signal = new AbortController().signal;

describe('effort', () => {
  it('knows which models take it and how to send it', () => {
    expect(supportsEffort('global.anthropic.claude-opus-5-5')).toBe(true);
    expect(supportsEffort('global.anthropic.claude-sonnet-4-8')).toBe(true);
    expect(supportsEffort('global.anthropic.claude-sonnet-4-6')).toBe(false);
    expect(supportsEffort('global.openai.gpt-6.3-astra')).toBe(true);
    expect(supportsEffort('global.xai.grok-5')).toBe(false);
    expect(effortFields('global.anthropic.claude-opus-5-5', 'max')).toEqual({ thinking: { type: 'adaptive' }, output_config: { effort: 'max' } });
    // Opus 4.8 does not think unless asked; Haiku 4.5 takes no adaptive thinking.
    expect(effortFields('global.anthropic.claude-opus-4-8', 'low')).toEqual({ thinking: { type: 'adaptive' }, output_config: { effort: 'low' } });
    expect(effortFields('global.anthropic.claude-haiku-4-5-20251001-v1:0', 'low')).toBeUndefined();
    expect(effortFields('global.openai.gpt-6.3-astra', 'low')).toEqual({ reasoning: { effort: 'low' } });
    expect(effortFields('global.xai.grok-5', 'high')).toBeUndefined();
    expect(maxTokensFor('max')).toBeGreaterThan(maxTokensFor('low'));
  });
});

describe('permission modes', () => {
  const ask = (group: Tool['group']): Tool => ({
    name: 'x',
    title: 'x',
    description: 'x',
    inputSchema: { type: 'object', properties: {} },
    summarize: () => 'x',
    group,
    needsApproval: () => true,
    run: async () => ({ text: '' }),
  });
  it('asks in Ask first, skips file approvals in Auto edits, and never asks in Full access', () => {
    expect(needsApproval(ask('shell'), {}, 'ask')).toBe(true);
    expect(needsApproval(ask('files'), {}, 'edits')).toBe(false);
    expect(needsApproval(ask('shell'), {}, 'edits')).toBe(true);
    expect(needsApproval(ask('desktop'), {}, 'full')).toBe(false);
  });
});

describe('shell_run', () => {
  const cwd = os.tmpdir();
  it('runs PowerShell and returns output, errors and the exit code', async () => {
    const r = await runPowerShell("Write-Output 'hello'; Write-Error 'oops'; cmd /c exit 3", { cwd, timeoutMs: 60_000, signal });
    expect(r.output).toContain('hello');
    expect(r.output).toContain('oops');
    expect(r.code).toBe(3);
  }, 70_000);

  it('stops a command at its timeout', async () => {
    const r = await runPowerShell('Start-Sleep -Seconds 20', { cwd, timeoutMs: 1500, signal });
    expect(r.timedOut).toBe(true);
  }, 30_000);

  it('runs the administrator script path (without the UAC prompt in tests)', async () => {
    const r = await runElevated("Write-Output (Get-Location).Path; Write-Output 'done'", { cwd, timeoutMs: 60_000, signal }, false);
    expect(r.output).toContain('done');
    expect(r.code).toBe(0);
  }, 70_000);

  it('tool reports output and masks secrets', async () => {
    const [tool] = shellTools(() => false);
    const r = await tool!.run({ command: `Write-Output 'key ${FAKE_KEY_ID}'` }, { signal });
    expect(r.text).toContain('Exit code 0');
    expect(r.text).not.toContain(FAKE_KEY_ID);
  }, 70_000);

  it('tidies NULs and long output', () => {
    expect(tidyOutput('a\u0000b\r\n\r\n\r\n\r\nc')).toBe('ab\n\nc');
    expect(tidyOutput('x'.repeat(50), 10)).toMatch(/earlier characters cut/);
  });
});

describe('files_search', () => {
  it('finds lines in text files and skips node_modules', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-search-'));
    fs.writeFileSync(path.join(dir, 'a.ts'), 'const one = 1;\nfunction sendMessage() {}\n');
    fs.mkdirSync(path.join(dir, 'node_modules'));
    fs.writeFileSync(path.join(dir, 'node_modules', 'b.ts'), 'function sendMessage() {}\n');
    const hits = await searchFiles(dir, 'function\\s+send', '*.ts');
    expect(hits).toEqual(['a.ts:2: function sendMessage() {}']);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('skills', () => {
  it('reads front matter, including folded descriptions', () => {
    const s = parseSkill('---\nname: ralph-loop\ndescription: >-\n  Self-healing loop.\n  Runs checks.\n---\n# Body\nSteps');
    expect(s.name).toBe('ralph-loop');
    expect(s.description).toBe('Self-healing loop. Runs checks.');
    expect(s.body).toBe('# Body\nSteps');
    expect(parseSkill('no front matter').body).toBe('no front matter');
  });
});

describe('Claude profile import', () => {
  it('keeps sections about the user and drops instructions for other tools', () => {
    const md = [
      '# Global Directives',
      '## Token budget',
      '- be concise',
      '# My Claude memory (export)',
      '## About me',
      '- My name is **Alex**.',
      '- Laptop: `RTX 5060`.',
      '## Gaming',
      '- Path of Exile.',
      '# graphify',
      '- trigger',
    ].join('\n');
    expect(parseProfile(md)).toEqual([
      { key: 'profile_about_me', value: '- My name is Alex.\n- Laptop: RTX 5060.' },
      { key: 'profile_gaming', value: '- Path of Exile.' },
    ]);
  });
});

async function* events(list: ConverseStreamOutput[]) {
  for (const e of list) yield e;
}

describe('Ultracode helper agents', () => {
  it('runs helpers in parallel and adds their tokens to the total', async () => {
    const send = vi.fn(async (input: { messages?: Array<{ content?: Array<{ text?: string }> }>; system?: Array<{ text?: string }> }) => {
      const helper = input.system?.[0]?.text?.includes('helper agent');
      if (helper) {
        const brief = input.messages?.[0]?.content?.[0]?.text ?? '';
        return events([
          { contentBlockDelta: { contentBlockIndex: 0, delta: { text: `report for ${brief}` } } },
          { messageStop: { stopReason: 'end_turn' } },
          { metadata: { usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 } } },
        ] as ConverseStreamOutput[]);
      }
      if (send.mock.calls.filter((c) => !c[0].system?.[0]?.text?.includes('helper agent')).length === 1) {
        return events([
          { contentBlockStart: { contentBlockIndex: 0, start: { toolUse: { toolUseId: 'a1', name: 'agents_run' } } } },
          { contentBlockDelta: { contentBlockIndex: 0, delta: { toolUse: { input: '{"tasks":[{"title":"One","prompt":"task one"},{"title":"Two","prompt":"task two"}]}' } } } },
          { messageStop: { stopReason: 'tool_use' } },
          { metadata: { usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } } },
        ] as ConverseStreamOutput[]);
      }
      return events([
        { contentBlockDelta: { contentBlockIndex: 0, delta: { text: 'All done.' } } },
        { messageStop: { stopReason: 'end_turn' } },
        { metadata: { usage: { inputTokens: 20, outputTokens: 2, totalTokens: 22 } } },
      ] as ConverseStreamOutput[]);
    });
    const seen: ToolEvent[] = [];
    let text = '';
    const r = await runAgent({
      modelId: 'm',
      system: 'main',
      turns: [{ role: 'user', text: 'big job' }],
      tools: agentTools(),
      signal,
      onText: (d) => (text += d),
      onTool: (e) => seen.push(e),
      send: send as never,
    });
    expect(text).toBe('All done.');
    const done = seen.find((e) => e.name === 'agents_run' && e.status === 'done');
    expect(done?.detail).toContain('## One\nreport for task one');
    expect(done?.detail).toContain('## Two\nreport for task two');
    expect(r.inputTokens).toBe(10 + 20 + 200);
    expect(r.outputTokens).toBe(5 + 2 + 20);
  });
});

describe('secrets stay hidden from the model', () => {
  it('masks an AWS key CSV and refuses to write masked text back', async () => {
    const csv = `Access key ID,Secret access key\n${FAKE_KEY_ID},${FAKE_SECRET}\n`;
    const masked = maskForModel(csv);
    expect(masked).not.toContain(FAKE_KEY_ID);
    expect(masked).not.toContain(FAKE_SECRET);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-mask-'));
    const tools = filesTools(dir, () => false);
    const write = tools.find((t) => t.name === 'files_write')!;
    const r = await write.run({ path: 'keys.csv', content: masked }, { signal });
    expect(r.isError).toBe(true);
    expect(fs.existsSync(path.join(dir, 'keys.csv'))).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
