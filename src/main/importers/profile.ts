import os from 'node:os';
import path from 'node:path';
import type { ProfileImportResult } from '@shared/ipc-types';
import { adoptLegacyMemories, importMemory, looksSecret, removeImported, type ImportOutcome } from '../store/memory';
import { novelLines } from '../store/similarity';
import { antigravityProfileFiles } from './antigravity';
import { readText } from './memories';

const MAX_VALUE = 2000;
/** Only these top-level parts of a profile file describe the user; the rest are instructions for other tools. */
const KEEP_TOP = [/claude memory/i, /user identity/i, /about me/i];
/** Sections about how another tool should run (its loops, skills, budgets), not about the user. */
const SKIP_SECTION = [/\bprotocols?\b/i, /\bexecution\b/i, /\bskills?\b/i, /\btoken\b/i, /\bbudget\b/i];

export interface ProfileMemory {
  key: string;
  value: string;
}

function keyOf(prefix: string, heading: string): string {
  const slug = heading
    .toLowerCase()
    .replace(/^\d+[.)]\s*/, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+/, '')
    .slice(0, 48)
    .replace(/_+$/, '');
  return `${prefix}${slug || 'note'}`;
}

function clean(lines: string[]): string {
  const kept = lines
    .filter((l) => !/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(l))
    .map((l) => l.replace(/\*\*|`/g, '').replace(/^\s*[-*]\s+/, '- ').trim())
    .filter(Boolean);
  let value = '';
  for (const line of kept) {
    if (value.length + line.length + 1 > MAX_VALUE) break;
    value += (value ? '\n' : '') + line;
  }
  return value;
}

/** Splits a profile file into one memory per section about the user (headings two or three levels deep). */
export function parseProfile(markdown: string, keyPrefix = 'profile_'): ProfileMemory[] {
  const out: ProfileMemory[] = [];
  const keys = new Set<string>();
  let top = '';
  let heading = '';
  let body: string[] = [];
  let inFence = false;
  const flush = () => {
    if (heading && KEEP_TOP.some((r) => r.test(top)) && !SKIP_SECTION.some((r) => r.test(heading))) {
      const value = clean(body);
      let key = keyOf(keyPrefix, heading);
      // The same heading twice gets its own key instead of overwriting the first.
      for (let n = 2; keys.has(key); n++) key = `${keyOf(keyPrefix, heading).slice(0, 60)}_${n}`;
      keys.add(key);
      if (value && !looksSecret(value)) out.push({ key, value });
    }
    body = [];
  };
  for (const line of markdown.split(/\r?\n/)) {
    // A "# comment" inside a code block is not a heading.
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const m = inFence ? null : /^(#{1,3})\s+(.+?)\s*#*$/.exec(line);
    if (m) {
      flush();
      if (m[1] === '#') {
        top = m[2] ?? '';
        heading = '';
      } else heading = m[2] ?? '';
      continue;
    }
    if (heading) body.push(line);
  }
  flush();
  return out;
}

export function claudeProfilePath(home = os.homedir()): string {
  return path.join(home, '.claude', 'CLAUDE.md');
}

function read(file: string): string {
  try {
    return readText(file);
  } catch {
    return '';
  }
}

function tally(result: ProfileImportResult, outcome: ImportOutcome): void {
  if (outcome === 'added') result.added++;
  else if (outcome === 'updated') result.updated++;
  else if (outcome === 'skipped-deleted') result.skippedDeleted++;
  else if (outcome === 'skipped-edited') result.skippedEdited++;
}

/**
 * Copies the user's profile from ~/.claude/CLAUDE.md and from Antigravity's profile plugin into memories.
 * From Antigravity, only lines the Claude profile does not already say are kept. Memories the user forgot
 * stay forgotten, edited ones stay as the user left them, and sections that disappeared are removed.
 */
export function importProfiles(home = os.homedir()): ProfileImportResult {
  const result: ProfileImportResult = { added: 0, updated: 0, skippedDeleted: 0, skippedEdited: 0, files: [] };
  const claudeText = read(claudeProfilePath(home));
  if (claudeText) {
    const memories = parseProfile(claudeText);
    // Profile notes an older version imported (same text as now) belong to this importer.
    adoptLegacyMemories('claude-profile', memories);
    for (const m of memories) tally(result, importMemory('claude-profile', m.key, m.value));
    // A file that has text but yields no sections (an odd format, a bad encoding) must not wipe the imported ones.
    if (memories.length || !claudeText.trim()) removeImported('claude-profile', memories.map((m) => m.key));
    result.files.push(claudeProfilePath(home));
  }

  const kept: string[] = [];
  let parsedAny = false;
  for (const file of antigravityProfileFiles(home)) {
    const sections = parseProfile(read(file), 'profile_ag_');
    if (sections.length) parsedAny = true;
    for (const m of sections) {
      const fresh = novelLines(m.value, claudeText).join('\n');
      if (!fresh) continue;
      kept.push(m.key);
      tally(result, importMemory('antigravity-profile', m.key, fresh));
    }
    result.files.push(file);
  }
  if (parsedAny || !antigravityProfileFiles(home).length) removeImported('antigravity-profile', kept);
  return result;
}
