import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SkillInfo } from '@shared/ipc-types';
import { antigravitySkillRoots, isDir } from './importers/antigravity';
import type { Tool } from './tools/types';

const MAX_SKILL = 40_000;
const MAX_LISTED = 60;
const MAX_GROUPS = 8;
const SUMMARY_MAX = 1_400;
const CACHE_MS = 30_000;

export interface Skill extends SkillInfo {
  body: string;
  dir: string | null;
}

/** Skills that ship with the app. */
const BUILT_IN: Array<Omit<Skill, 'source' | 'dir' | 'file'>> = [
  {
    name: 'pc-health-check',
    description: 'Scan a Windows PC for corrupt system files, disk errors and crashes, then repair only what is broken. Use for "scan my laptop", "fix corrupt files", slowness or crashes.',
    body: [
      '# PC health check',
      '',
      'Run every step yourself with shell_run. Report findings in plain words, then repair.',
      '',
      '1. Read-only checks first (admin: true, raise timeoutSec to 1800 for DISM):',
      '   - `DISM /Online /Cleanup-Image /CheckHealth`, then `DISM /Online /Cleanup-Image /ScanHealth`',
      '   - `sfc /verifyonly`',
      '   - `chkdsk C: /scan`',
      '   - Disk health: `Get-PhysicalDisk | Select FriendlyName, HealthStatus, OperationalStatus`',
      '   - Recent crashes: `Get-WinEvent -FilterHashtable @{LogName="System"; Level=1,2; StartTime=(Get-Date).AddDays(-7)} -MaxEvents 40`',
      '2. Summarise what is actually broken. Some PCs run a debloated Windows (for example AtlasOS) where services, Defender or',
      '   Windows Update are disabled on purpose: report those as intentional, never "fix" them.',
      '3. Repair only real problems, after the user says yes in the chat:',
      '   - Component store damage: `DISM /Online /Cleanup-Image /RestoreHealth`, then `sfc /scannow`.',
      '   - File system errors: `chkdsk C: /spotfix` (may need a restart; say so).',
      '4. Re-run the matching check to confirm the fix, and tell the user if a restart is needed.',
    ].join('\n'),
  },
  {
    name: 'clean-commit',
    description: 'Commit work in a git repository with a clean Conventional Commits message.',
    body: [
      '# Clean commit',
      '',
      '1. `git status` and `git diff --stat` with shell_run; make sure only the intended files are staged.',
      '2. Check the diff for secrets (keys, tokens, .env files) and stop if any are found.',
      '3. Run the project\'s checks (lint, typecheck, tests) when it has them, and fix failures first.',
      '4. Commit with a Conventional Commits message (`feat:`, `fix:`, `chore:` ...) in plain English.',
      '5. Push only when the user asked for it.',
    ].join('\n'),
  },
  {
    name: 'build-and-verify',
    description: 'Implement a code change and keep fixing it until the build, linter and tests pass. Use for coding tasks in a project folder.',
    body: [
      '# Build and verify',
      '',
      '1. Explore: files_list, files_search and files_read to learn how the project is laid out and how it is built and tested',
      '   (package.json scripts, pyproject, Makefile, README).',
      '2. Plan the smallest change that does the job. Match the project\'s style.',
      '3. Edit with files_edit (exact text) or files_write for new files.',
      '4. Run the checks with shell_run (typecheck, lint, tests, build). Read every error, fix the cause, and run again until clean.',
      '5. Report what changed (files and why) and the final check results. Say plainly if anything is still failing.',
    ].join('\n'),
  },
];

/** Reads `name` and `description` from YAML front matter, including folded (`>-`, `|`) values. */
export function parseSkill(text: string): { name?: string; description?: string; body: string } {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { body: text };
  const lines = (m[1] ?? '').split(/\r?\n/);
  const meta: Record<string, string> = {};
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(lines[i] ?? '');
    if (!kv?.[1]) continue;
    let value = (kv[2] ?? '').trim();
    if (/^[>|][+-]?$/.test(value)) {
      const folded: string[] = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1] ?? '')) folded.push((lines[++i] ?? '').trim());
      value = folded.join(' ');
    }
    meta[kv[1]] = value.replace(/^(['"])(.*)\1$/, '$2');
  }
  return { name: meta.name, description: meta.description, body: text.slice(m[0].length) };
}

function readDir(root: string, source: SkillInfo['source']): Skill[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: Skill[] = [];
  for (const e of entries) {
    const dir = path.join(root, e.name);
    // Junctions and symlinks report isDirectory() false; follow them when they point at a folder.
    if (!e.isDirectory() && !(e.isSymbolicLink() && isDir(dir))) continue;
    const file = path.join(dir, 'SKILL.md');
    let text: string;
    let real: string;
    try {
      text = fs.readFileSync(file, 'utf8');
      real = fs.realpathSync(file);
    } catch {
      continue;
    }
    const s = parseSkill(text);
    const name = (s.name || e.name).trim();
    out.push({ name, description: (s.description ?? '').trim(), body: s.body, file: real, dir: path.dirname(real), source, group: source === 'antigravity' ? groupOf(name) : undefined });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Family of an Antigravity skill, for the short summary and the Settings list. */
export function groupOf(name: string): string {
  if (/^gsd-/.test(name)) return 'gsd';
  if (/^(aws-|amazon-)|^(launch-with-aws|signing-in-to-aws)$/.test(name)) return 'aws';
  if (/^firebase-|^xcode-project-setup$/.test(name)) return 'firebase';
  return 'other';
}

const GROUP_HINT: Record<string, string> = {
  gsd: 'GSD spec-driven project workflow: new project, discuss, plan, execute and verify phases, reviews, milestones',
  aws: 'AWS: CDK, CloudFormation, IAM, serverless, containers, databases, storage, networking, Bedrock, costs',
  firebase: 'Firebase: hosting, auth, Firestore, Data Connect, Crashlytics, Remote Config, security rules',
};

export function userSkillsDir(): string {
  return path.join(os.homedir(), '.kodawa', 'skills');
}

/** Every skill, best copy first: the user's own, the app's, Claude's, then Antigravity's (deduped by file and by name). */
export function loadSkills(home = os.homedir()): Skill[] {
  const found = [
    ...readDir(path.join(home, '.kodawa', 'skills'), 'kodawa'),
    ...BUILT_IN.map((s) => ({ ...s, source: 'built-in' as const, dir: null, file: '' })),
    ...readDir(path.join(home, '.claude', 'skills'), 'claude'),
    ...antigravitySkillRoots(home).flatMap((root) => readDir(root, 'antigravity')),
  ];
  const names = new Set<string>();
  const files = new Set<string>();
  return found.filter((s) => {
    const name = s.name.toLowerCase();
    const file = s.file.toLowerCase();
    if (names.has(name) || (file && files.has(file))) return false;
    names.add(name);
    if (file) files.add(file);
    return true;
  });
}

let cache: { at: number; skills: Skill[] } | null = null;

function allSkills(): Skill[] {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.skills;
  const skills = loadSkills();
  cache = { at: Date.now(), skills };
  return skills;
}

export function listSkills(): SkillInfo[] {
  return allSkills().map(({ name, description, file, source, group }) => ({ name, description, file, source, ...(group ? { group } : {}) }));
}

/** One line per family of Antigravity skills, so the prompt stays small however many are installed. */
export function antigravitySummary(skills: Skill[]): string {
  const ag = skills.filter((s) => s.source === 'antigravity');
  if (!ag.length) return '';
  const groups = new Map<string, Skill[]>();
  for (const s of ag) groups.set(s.group ?? 'other', [...(groups.get(s.group ?? 'other') ?? []), s]);
  const order = [...groups.entries()].sort((a, b) => (a[0] === 'other' ? 1 : b[0] === 'other' ? -1 : b[1].length - a[1].length || a[0].localeCompare(b[0])));
  const lines = order.slice(0, MAX_GROUPS).map(([group, list]) => {
    const names = list.map((s) => s.name).sort();
    const hint = GROUP_HINT[group] ? `${GROUP_HINT[group]}. ` : '';
    const examples = group === 'other' ? names.join(', ') : `e.g. ${names.slice(0, 6).join(', ')}`;
    return `- ${group} (${list.length}): ${hint}${examples}`.slice(0, 260);
  });
  return [
    `More skills from Antigravity (${ag.length}), not listed one by one: find one with skill_search (task words or a family name), then load it with skill_use.`,
    ...lines,
  ]
    .join('\n')
    .slice(0, SUMMARY_MAX);
}

/** Skill list for the system prompt: names and one-line descriptions only; the model loads a skill when it needs it. */
export function skillsPrompt(skills: Skill[] = allSkills()): string {
  const listed = skills.filter((s) => s.source !== 'antigravity').slice(0, MAX_LISTED);
  if (!skills.length) return '';
  return [
    'Skills: step-by-step playbooks you can load with skill_use when a task matches one. If the user starts a message with',
    '/name of a skill, load that skill first.',
    ...listed.map((s) => `- ${s.name}: ${s.description.replace(/\s+/g, ' ').slice(0, 170)}`),
    antigravitySummary(skills),
  ]
    .filter(Boolean)
    .join('\n');
}

const STOP_WORDS = new Set(['a', 'an', 'the', 'to', 'for', 'of', 'in', 'on', 'and', 'or', 'with', 'my', 'me', 'how', 'do', 'i', 'is', 'it', 'skill', 'skills']);
const words = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP_WORDS.has(w));

/** Ranks skills for a few task words: name words count most, then the family, then the description. */
export function searchSkills(query: string, skills: Skill[] = allSkills(), limit = 6): Skill[] {
  const terms = words(query);
  const exact = query.trim().toLowerCase().replace(/^\//, '').replace(/[\s:]+/g, '-');
  if (!terms.length && !exact) return [];
  const df = new Map<string, number>();
  const docs = skills.map((s) => {
    const nameWords = new Set(words(s.name));
    const descWords = new Set(words(s.description));
    for (const w of new Set([...nameWords, ...descWords])) df.set(w, (df.get(w) ?? 0) + 1);
    return { s, nameWords, descWords };
  });
  const idf = (w: string) => Math.log(1 + skills.length / (1 + (df.get(w) ?? 0)));
  const scored = docs.map(({ s, nameWords, descWords }) => {
    let score = s.name.toLowerCase() === exact ? 20 : 0;
    for (const t of terms) {
      if (nameWords.has(t)) score += 4 * idf(t);
      else if (t.length >= 3 && [...nameWords].some((w) => w.startsWith(t))) score += 2 * idf(t);
      if (s.group === t) score += 3;
      if (descWords.has(t)) score += idf(t);
      else if (t.length >= 4 && [...descWords].some((w) => w.startsWith(t))) score += 0.5 * idf(t);
    }
    return { s, score };
  });
  return scored
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.s.name.length - b.s.name.length)
    .slice(0, Math.max(1, Math.min(10, limit)))
    .map((x) => x.s);
}

function gitBash(): string | null {
  const candidates = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean).map((p) => path.join(String(p), 'Git', 'bin', 'bash.exe'));
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

/** How to use a skill written for Antigravity from this app. */
function antigravityNote(): string {
  const bash = gitBash();
  return [
    'Note: this skill was written for Antigravity. Adapt it as follows:',
    `- "~" means the user's home folder (${os.homedir()}); files_read accepts ~ paths. Lines like "@~/.gemini/..." name files to read with files_read.`,
    '- Replace $ARGUMENTS and similar placeholders with what the user asked for.',
    bash
      ? `- Its commands are written for bash. Run them through Git Bash with shell_run (& '${bash}' -lc '...'), or rewrite them for PowerShell.`
      : '- Its commands are written for bash; rewrite them for PowerShell before running them with shell_run.',
    '- Use python (not python3). Tools it names that you do not have: ask the user in the chat instead of AskUserQuestion, use agents_run instead of spawning agents, and skip MCP-only steps.',
  ].join('\n');
}

export function skillTools(): Tool[] {
  return [
    {
      name: 'skill_use',
      title: 'Load a skill',
      description: 'Load the full instructions of a skill (from the list in the system prompt, or found with skill_search), then follow them.',
      inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'Skill name.' } }, required: ['name'], additionalProperties: false },
      summarize: (i) => `Loaded the ${String(i.name)} skill`,
      run: async (i) => {
        const wanted = String(i.name).replace(/^\//, '').trim().toLowerCase().replace(/[\s:]+/g, '-');
        const exact = String(i.name).replace(/^\//, '').trim().toLowerCase();
        const skill = allSkills().find((s) => s.name.toLowerCase() === exact) ?? allSkills().find((s) => s.name.toLowerCase() === wanted);
        if (!skill) {
          const close = searchSkills(String(i.name), allSkills(), 5).map((s) => s.name);
          return { text: `No skill named "${String(i.name)}".${close.length ? ` Closest: ${close.join(', ')}.` : ' Try skill_search.'}`, isError: true };
        }
        const body = skill.body.length > MAX_SKILL ? `${skill.body.slice(0, MAX_SKILL)}\n[... truncated]` : skill.body;
        const where = skill.dir ? `\n\n(Skill folder: ${skill.dir}. Files it mentions are relative to that folder; read them with files_read.)` : '';
        const note = skill.source === 'antigravity' ? `\n\n${antigravityNote()}` : '';
        return { text: `${body}${where}${note}` };
      },
    },
    {
      name: 'skill_search',
      title: 'Find a skill',
      description: 'Search all installed skills (including the many from Antigravity) by task words or a family name such as aws, gsd or firebase. Returns names and short descriptions; load one with skill_use.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'A few words about the task, e.g. "deploy firebase hosting".' },
          limit: { type: 'number', description: 'How many results, 1 to 10 (default 6).' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      summarize: (i) => `Searched skills for "${String(i.query)}"`,
      run: async (i) => {
        const hits = searchSkills(String(i.query), allSkills(), Number(i.limit) || 6);
        if (!hits.length) return { text: 'No matching skill.' };
        return { text: hits.map((s) => `- ${s.name} (${s.source}): ${s.description.replace(/\s+/g, ' ').slice(0, 200)}`).join('\n') };
      },
    },
  ];
}
