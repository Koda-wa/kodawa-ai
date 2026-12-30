import fs from 'node:fs';
import path from 'node:path';

/*
 * Google Antigravity keeps its setup in ~/.gemini: skills in config/skills and skills/, plugins in
 * config/plugins/<name> (each with plugin.json, optional skills/ and rules/AGENTS.md), and which plugins
 * are on in config/config.json. Every reader here returns an empty result when something is missing,
 * because Antigravity may change its layout.
 */

export function geminiDir(home: string): string {
  return path.join(home, '.gemini');
}

/** JSON.parse that tolerates a UTF-8 BOM (some plugin.json files have one). */
export function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as unknown;
  } catch {
    return null;
  }
}

export interface AntigravityPlugin {
  name: string;
  dir: string;
  description: string;
}

/** Installed plugins that are not switched off in config/config.json (a missing entry counts as on). */
export function enabledPlugins(home: string): AntigravityPlugin[] {
  const root = path.join(geminiDir(home), 'config', 'plugins');
  const config = readJson(path.join(geminiDir(home), 'config', 'config.json')) as { plugins?: Record<string, { enabled?: boolean }> } | null;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: AntigravityPlugin[] = [];
  for (const e of entries) {
    const dir = path.join(root, e.name);
    if (!isDir(dir) || config?.plugins?.[e.name]?.enabled === false) continue;
    const meta = readJson(path.join(dir, 'plugin.json')) as { description?: string } | null;
    out.push({ name: e.name, dir, description: String(meta?.description ?? '') });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** True for folders, including junctions and symlinks that point at one. */
export function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Folders that hold <skill>/SKILL.md, best copies first. */
export function antigravitySkillRoots(home: string): string[] {
  const g = geminiDir(home);
  return [path.join(g, 'config', 'skills'), path.join(g, 'skills'), ...enabledPlugins(home).map((p) => path.join(p.dir, 'skills'))].filter(isDir);
}

/** rules/AGENTS.md of enabled plugins that describe the user (their first heading names a profile). */
export function antigravityProfileFiles(home: string): string[] {
  const out: string[] = [];
  for (const p of enabledPlugins(home)) {
    const file = path.join(p.dir, 'rules', 'AGENTS.md');
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const first = /^#\s+(.+)$/m.exec(text)?.[1] ?? '';
    if (/user identity|about me|profile/i.test(first)) out.push(file);
  }
  return out;
}
