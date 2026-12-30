import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expandSteps, pickModel, ready } from './helpers';
import { _electron as electron, expect, test } from '@playwright/test';

// Roblox Studio ships its own MCP server (StudioMCP.exe). Add it as a command connector and let Astra read the Studio state.
// Runs only on a PC where Roblox Studio is open and the launcher script exists.
const LAUNCHER = path.join(os.homedir(), '.kodawa', 'roblox', 'studio-mcp.cmd');

function studioOpen(): boolean {
  if (process.platform !== 'win32' || !fs.existsSync(LAUNCHER)) return false;
  try {
    const out = execFileSync('tasklist', ['/fi', 'imagename eq RobloxStudioBeta.exe', '/nh'], { encoding: 'utf8' });
    return /RobloxStudioBeta\.exe/i.test(out);
  } catch {
    return false;
  }
}

test('the Roblox Studio connector connects and Astra reads the Studio state', async () => {
  test.skip(!studioOpen(), 'Roblox Studio is not open on this PC.');
  test.setTimeout(240_000);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-e2e-'));
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  try {
    const page = await app.firstWindow();
    await ready(page);
    await page.locator('.settings-btn').click();
    await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Connectors' }).click();
    const form = page.locator('form').filter({ has: page.getByRole('button', { name: 'Add connector' }) });
    await form.getByPlaceholder('My server').fill('Roblox Studio');
    await form.getByRole('radio', { name: 'On this PC (command)' }).click();
    await form.getByPlaceholder(/^npx -y/).fill(LAUNCHER);
    await form.getByRole('button', { name: 'Add connector' }).click();
    const row = page.locator('.conn').filter({ hasText: 'Roblox Studio' });
    await expect(row).toContainText(/Connected · \d+ tools/, { timeout: 60_000 });
    await page.screenshot({ path: 'test-results/roblox-connector.png' });
    await page.getByRole('button', { name: 'Close', exact: true }).click();

    await pickModel(page, 'GPT-6.3 Astra');
    await page.getByRole('button', { name: /^Effort:/ }).click();
    await page.getByRole('option', { name: /^Low/ }).click();
    await page
      .getByPlaceholder('Message Kodawa AI')
      .fill('Use the Roblox Studio connector to read the current Studio state. Then reply with only one line: MODE=<the current Studio mode>.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const reply = page.locator('article.msg.assistant').last();
    await expect(reply.locator('.meta')).toBeVisible({ timeout: 150_000 });
    await expandSteps(reply);
    await expect(reply.locator('.tool.done .tool-summary').filter({ hasText: 'Roblox Studio' }).first()).toBeVisible();
    await expect(reply).toContainText(/MODE=\s*(Edit|Play|Run|Server|Client)/i);
    await page.screenshot({ path: 'test-results/roblox-chat.png' });
  } finally {
    await app.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
