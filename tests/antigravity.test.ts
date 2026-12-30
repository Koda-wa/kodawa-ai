import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '' }, safeStorage: {} }));
vi.mock('../src/main/bedrock/clients', () => ({ runtimeClient: () => ({}), controlClient: () => ({}) }));

import { antigravityProfileFiles, enabledPlugins } from '../src/main/importers/antigravity';
import { importProfiles, parseProfile } from '../src/main/importers/profile';
import { readProjectRules } from '../src/main/importers/rules';
import { explainBedrockError } from '../src/main/bedrock/retention';
import { projectBlock } from '../src/main/persona';
import { antigravitySummary, groupOf, loadSkills, searchSkills, skillsPrompt, type Skill } from '../src/main/skills';
import { deleteMemory, importMemory, initMemory, listMemories, removeImported, saveMemory } from '../src/main/store/memory';
import { novelLines } from '../src/main/store/similarity';
import { resolvePath } from '../src/main/tools/files-tools';
import type { ProjectContext } from '../src/shared/ipc-types';

function tempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-home-'));
}

function skill(dir: string, name: string, description: string, body = '# Steps\nDo it.'): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n${body}`);
}

describe('Antigravity skills', () => {
  const home = tempHome();
  const g = path.join(home, '.gemini');
  skill(path.join(home, '.claude', 'skills', 'unslop'), 'unslop', 'Claude copy of unslop');
  skill(path.join(g, 'config', 'skills', 'unslop'), 'unslop', 'Antigravity copy of unslop');
  skill(path.join(g, 'config', 'skills', 'gsd-plan-phase'), 'gsd-plan-phase', '"Plan the next phase"');
  skill(path.join(g, 'config', 'skills', 'aws-cdk'), 'aws-cdk', 'Build AWS infrastructure with CDK');
  skill(path.join(g, 'config', 'skills', 'notion'), 'notion', 'Work with Notion pages');
  skill(path.join(g, 'config', 'plugins', 'firebase', 'skills', 'firebase_hosting_basics'), 'firebase-hosting-basics', 'Deploy a site with Firebase Hosting');
  skill(path.join(g, 'config', 'plugins', 'off', 'skills', 'hidden'), 'hidden-skill', 'From a disabled plugin');
  fs.writeFileSync(path.join(g, 'config', 'plugins', 'firebase', 'plugin.json'), '\uFEFF{"name":"firebase","description":"Firebase"}');
  fs.writeFileSync(path.join(g, 'config', 'config.json'), JSON.stringify({ plugins: { off: { enabled: false } } }));
  // The same folder reached through a junction must load once.
  fs.mkdirSync(path.join(g, 'skills'), { recursive: true });
  fs.symlinkSync(path.join(g, 'config', 'skills', 'notion'), path.join(g, 'skills', 'notion-link'), 'junction');

  const skills = loadSkills(home);
  const ag = skills.filter((s) => s.source === 'antigravity');

  it('reads config/skills, skills/ (through junctions) and enabled plugins, and skips disabled ones', () => {
    expect(ag.map((s) => s.name).sort()).toEqual(['aws-cdk', 'firebase-hosting-basics', 'gsd-plan-phase', 'notion']);
    expect(enabledPlugins(home).map((p) => p.name)).toEqual(['firebase']);
  });

  it('keeps the Claude copy when names collide', () => {
    expect(skills.find((s) => s.name === 'unslop')?.source).toBe('claude');
  });

  it('groups families and keeps the prompt small', () => {
    expect(groupOf('gsd-quick')).toBe('gsd');
    expect(groupOf('signing-in-to-aws')).toBe('aws');
    expect(groupOf('firebase-auth-basics')).toBe('firebase');
    const prompt = skillsPrompt(skills);
    expect(prompt).toContain('More skills from Antigravity (4)');
    expect(prompt).not.toContain('- aws-cdk:');
    const many: Skill[] = Array.from({ length: 500 }, (_, n) => ({
      name: `fam${n % 40}-skill-${n}`,
      description: 'x'.repeat(300),
      file: `f${n}`,
      source: 'antigravity',
      group: `fam${n % 40}`,
      body: '',
      dir: null,
    }));
    expect(antigravitySummary(many).length).toBeLessThanOrEqual(1_400);
  });

  it('finds skills by task words, family and exact name', () => {
    expect(searchSkills('deploy firebase hosting', skills)[0]?.name).toBe('firebase-hosting-basics');
    expect(searchSkills('gsd plan phase', skills)[0]?.name).toBe('gsd-plan-phase');
    expect(searchSkills('notion', skills)[0]?.name).toBe('notion');
    expect(searchSkills('zzzz', skills)).toEqual([]);
  });
});

describe('memories from importers', () => {
  initMemory(new DatabaseSync(':memory:'));

  it('adds, updates and keeps the user version once it was edited', () => {
    expect(importMemory('src', 'note_a', 'first')).toBe('added');
    expect(importMemory('src', 'note_a', 'first')).toBe('unchanged');
    expect(importMemory('src', 'note_a', 'second')).toBe('updated');
    saveMemory('note_a', 'my own words');
    expect(importMemory('src', 'note_a', 'third')).toBe('skipped-edited');
    expect(listMemories().find((m) => m.key === 'note_a')?.value).toBe('my own words');
  });

  it('never brings back a memory the user forgot, until they save it again', () => {
    importMemory('src', 'note_b', 'text');
    deleteMemory('note_b');
    expect(importMemory('src', 'note_b', 'text')).toBe('skipped-deleted');
    saveMemory('note_b', 'back on purpose');
    expect(importMemory('src', 'note_b', 'back on purpose')).toBe('unchanged');
  });

  it('removes imported memories the source dropped, unless edited', () => {
    importMemory('gone', 'note_c', 'old');
    importMemory('gone', 'note_d', 'old');
    saveMemory('note_d', 'edited');
    expect(removeImported('gone', [])).toBe(1);
    expect(listMemories().map((m) => m.key)).toContain('note_d');
    expect(listMemories().map((m) => m.key)).not.toContain('note_c');
  });
});

describe('profiles from Claude and Antigravity', () => {
  it('skips rule lines and runtime sections', () => {
    const md = '# User Identity: Test\n## 1. Core Identity\n- Name: Test User\n---\n## 4. Autonomous Execution & Quality Protocols\n- run the loop';
    expect(parseProfile(md, 'profile_ag_')).toEqual([{ key: 'profile_ag_core_identity', value: '- Name: Test User' }]);
  });

  it('keeps only what the Claude profile does not already say', () => {
    expect(novelLines('- Laptop: RTX 5060 GPU.\n- Trains bodybuilding and calisthenics daily', 'Laptop: RTX 5060 GPU. Gym and calisthenics.')).toEqual([
      '- Trains bodybuilding and calisthenics daily',
    ]);
  });

  it('imports both files, then leaves forgotten notes alone', () => {
    initMemory(new DatabaseSync(':memory:'));
    const home = tempHome();
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), '# My Claude memory\n## About me\n- My name is Alex.\n- Laptop: RTX 5060 GPU.\n');
    const plugin = path.join(home, '.gemini', 'config', 'plugins', 'kukzze-profile');
    fs.mkdirSync(path.join(plugin, 'rules'), { recursive: true });
    fs.writeFileSync(
      path.join(plugin, 'rules', 'AGENTS.md'),
      '# User Identity & Master Directives\n## 1. Core Identity & Profile\n- My name is Alex.\n- Instagram posts fitness reels and edits\n',
    );
    expect(antigravityProfileFiles(home)).toHaveLength(1);
    const first = importProfiles(home);
    expect(first.added).toBe(2);
    expect(listMemories().find((m) => m.key === 'profile_ag_core_identity_profile')?.value).toBe('- Instagram posts fitness reels and edits');
    deleteMemory('profile_about_me');
    const again = importProfiles(home);
    expect(again.added).toBe(0);
    expect(again.skippedDeleted).toBe(1);
    expect(listMemories().map((m) => m.key)).not.toContain('profile_about_me');
  });
});

describe('project rule files', () => {
  it('reads top-level rule files once each, masks secrets and drops repeated lines', () => {
    const dir = tempHome();
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# Rules\nAlways run the tests before committing.\nToken ghp_abcdefghijklmnopqrstuvwxyz0123456789AB\r\n');
    fs.writeFileSync(path.join(dir, 'GEMINI.md'), 'Always run the tests before committing.\nUse pnpm, never npm.\n');
    fs.mkdirSync(path.join(dir, 'sub'));
    fs.writeFileSync(path.join(dir, 'sub', 'AGENTS.md'), 'nested rules');
    const r = readProjectRules(dir);
    expect(r.files).toEqual(['CLAUDE.md', 'GEMINI.md']);
    expect(r.text.match(/Always run the tests/g)).toHaveLength(1);
    expect(r.text).toContain('Use pnpm, never npm.');
    expect(r.text).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789AB');
    expect(r.text).not.toContain('nested rules');
  });

  it('puts the user notes first and keeps the project block within its budget', () => {
    const p: ProjectContext = {
      id: 'p',
      name: 'Big',
      folder: 'C:\\work\\big',
      notes: 'My own note.',
      memoryChars: 30_000,
      ruleFiles: ['CLAUDE.md', 'AGENTS.md'],
      createdAt: 0,
      memoryNotes: 'm'.repeat(30_000),
      rules: 'r'.repeat(30_000),
      rulesStamp: '',
    };
    const block = projectBlock(p, true);
    expect(block.indexOf('My own note.')).toBeLessThan(block.indexOf('rrrr'));
    expect(block.length).toBeLessThan(16_800);
    expect(block).toContain('read the files in C:\\work\\big with files_read');
  });
});

describe('small helpers', () => {
  it('expands ~ in file paths', () => {
    expect(resolvePath('C:/work', '~/notes.md')).toBe(path.join(os.homedir(), 'notes.md'));
    expect(resolvePath('C:/work', '@~/.gemini/x.md')).toBe(path.join(os.homedir(), '.gemini', 'x.md'));
    expect(resolvePath('C:/work', 'a.md')).toBe(path.resolve('C:/work', 'a.md'));
  });

  it('explains the Fable retention error', () => {
    expect(explainBedrockError("The model returned the following errors: data retention mode 'default' is not available for this model")).toMatch(/Allow Claude Fable and Opus 5.6/);
    expect(explainBedrockError('Something else')).toBe('Something else');
  });
});
