import fs from 'node:fs';
import { readText } from './memories';
import path from 'node:path';
import type { ProjectContext } from '@shared/ipc-types';
import { maskForModel } from '@shared/mask';
import { getProjectContext, listProjects, setProjectRules } from '../store/db';

/** Rule files that Claude Code, Codex and Antigravity read from the top of a project folder, in that order. */
export const RULE_FILES = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md'];
const MAX_FILE_BYTES = 300_000;

interface FoundRule {
  file: string;
  mtime: number;
  size: number;
}

function found(folder: string): FoundRule[] {
  const out: FoundRule[] = [];
  for (const file of RULE_FILES) {
    try {
      const st = fs.statSync(path.join(folder, file));
      if (st.isFile() && st.size <= MAX_FILE_BYTES) out.push({ file, mtime: Math.round(st.mtimeMs), size: st.size });
    } catch {
      // Not there.
    }
  }
  return out;
}

const stampOf = (rules: FoundRule[]) => rules.map((r) => `${r.file}:${r.mtime}:${r.size}`).join('|');

/**
 * Reads the folder's rule files into one text. Lines already given by an earlier file are dropped,
 * since the same rules are often copied into CLAUDE.md, AGENTS.md and GEMINI.md. Secrets are masked.
 */
export function readProjectRules(folder: string): { text: string; files: string[]; stamp: string } {
  const rules = found(folder);
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const r of rules) {
    let body: string;
    try {
      body = readText(path.join(folder, r.file)).replace(/\r\n?/g, '\n');
    } catch {
      continue;
    }
    // Lines an earlier file already gave are dropped; repeats inside one file stay as the author wrote them.
    const fromEarlier = new Set(seen);
    const lines = maskForModel(body)
      .split('\n')
      .filter((line) => {
        const key = line.trim().toLowerCase();
        if (key.length < 12) return true;
        seen.add(key);
        return !fromEarlier.has(key);
      });
    const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (text) parts.push(`--- ${r.file} ---\n${text}`);
  }
  return { text: parts.join('\n\n'), files: rules.map((r) => r.file), stamp: stampOf(rules) };
}

/** Re-reads a project's rule files when they changed (three stat calls when they did not). */
export function refreshProjectRules(project: ProjectContext): ProjectContext {
  if (!project.folder) return project;
  const stamp = stampOf(found(project.folder));
  if (stamp === project.rulesStamp) return project;
  const rules = readProjectRules(project.folder);
  setProjectRules(project.id, rules);
  return { ...project, rules: rules.text, ruleFiles: rules.files, rulesStamp: rules.stamp };
}

/** Refreshes rule files for every project with a folder. Returns how many projects have rules. */
export function importProjectRules(): number {
  let withRules = 0;
  for (const p of listProjects()) {
    if (!p.folder) continue;
    const ctx = getProjectContext(p.id);
    if (!ctx) continue;
    if (refreshProjectRules(ctx).rules) withRules++;
  }
  return withRules;
}
