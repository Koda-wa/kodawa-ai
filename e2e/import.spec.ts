import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, expect, test } from '@playwright/test';

// Reads this PC's real chat histories (read-only) into a throwaway database and checks the result.
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-import-e2e-'));

test('imports chats from other tools into projects by folder, without secrets', async () => {
  test.setTimeout(600_000);
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData } });
  try {
    const page = await app.firstWindow();
    const t0 = Date.now();
    const scan = await page.evaluate(() => window.kodawa.invoke('import:scan', undefined));
    console.log('scan', JSON.stringify(scan), `${Date.now() - t0}ms`);
    // The app imports on start by itself; wait until the chats are there.
    await expect.poll(async () => (await page.evaluate(() => window.kodawa.invoke('chats:list', undefined))).length, { timeout: 60_000 }).toBeGreaterThan(50);
    const chats = await page.evaluate(() => window.kodawa.invoke('chats:list', undefined));
    console.log('chats after start-up sync', chats.length);
    const again = await page.evaluate(() => window.kodawa.invoke('import:run', undefined));
    expect(again.imported).toBe(0);
    expect(scan.map((s) => s.label)).toEqual(['Claude Code', 'Codex CLI', 'Antigravity']);
    const projects = await page.evaluate(() => window.kodawa.invoke('projects:list', undefined));
    console.log('projects', projects.map((p) => `${p.name}=${p.folder}`).join(' | '));
    expect(projects.some((p) => /excelmasters/i.test(p.name))).toBe(true);
    expect(projects.some((p) => p.name === path.basename(os.homedir()))).toBe(true);
    expect(projects.some((p) => p.name === 'Home folder')).toBe(false);
    // Claude Code's folder memory and the folder's rule files arrive as imported project context, apart from the user's notes.
    const excel = projects.find((p) => /excelmasters/i.test(p.name));
    console.log('excelmasters', excel?.memoryChars, excel?.ruleFiles.join(','));
    expect(excel?.memoryChars ?? 0).toBeGreaterThan(0);
    expect(excel?.ruleFiles ?? []).toContain('CLAUDE.md');
    await page.reload();
    await expect(page.locator('.group-name').first()).toBeVisible();
    await expect(page.locator('.section-head', { hasText: 'No folder' })).toBeVisible();
    await page.screenshot({ path: 'test-results/import.png' });
  } finally {
    await app.close();
  }
  // No real secret value from LibreChat's .env may appear in the imported data.
  const env = fs.readFileSync(path.join(os.homedir(), 'LibreChat', '.env'), 'utf8');
  const secrets = env.split(/\r?\n/).map((l) => l.match(/^[A-Z0-9_]*(?:SECRET|KEY|TOKEN|PASSWORD|CREDS)[A-Z0-9_]*=(.{16,})$/)?.[1]?.replace(/^["']|["']$/g, '')).filter(Boolean) as string[];
  const db = new DatabaseSync(path.join(userData, 'kodawa.sqlite'), { readOnly: true });
  const all = (db.prepare('SELECT content FROM messages').all() as Array<{ content: string }>).map((r) => r.content).join('\n');
  db.close();
  const leaks = secrets.filter((s) => all.includes(s)).length;
  const keyIds = (all.match(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g) ?? []).length;
  console.log(`secret check: ${secrets.length} values checked, ${leaks} found, ${keyIds} AWS key ids found`);
  expect(leaks).toBe(0);
  expect(keyIds).toBe(0);
  fs.rmSync(userData, { recursive: true, force: true });
});
