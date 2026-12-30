import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pickModel, ready } from './helpers';
import { _electron as electron, expect, test } from '@playwright/test';

// Antigravity, signed in on this PC with a Google account, shows in Settings and answers a chat in Kodawa AI.
const agy = path.join(process.env.LOCALAPPDATA ?? '', 'agy', 'bin', 'agy.exe');

test('a signed-in agent app answers in a chat', async () => {
  test.skip(!fs.existsSync(agy), 'Antigravity is not installed on this PC.');
  test.setTimeout(300_000);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-e2e-'));
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  try {
    const page = await app.firstWindow();
    await ready(page);
    await page.locator('.settings-btn').click();
    await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: /Models/ }).click();
    await expect(page.getByText(/Signed in with your Google account/)).toBeVisible({ timeout: 90_000 });
    await page.screenshot({ path: 'test-results/agent-apps-settings.png' });
    await page.getByRole('button', { name: 'Close', exact: true }).click();

    await pickModel(page, 'Gemini Helium (Low)');
    await page.getByPlaceholder('Message Kodawa AI').fill('Reply with only the word PONG.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const answer = page.locator('article.msg.assistant').last();
    await expect(answer.locator('.meta')).toBeVisible({ timeout: 180_000 });
    await expect(answer).toContainText('PONG');
    await expect(answer.locator('.meta')).toContainText('Gemini Helium (Low)');
    // Tokens come from the app's own count; there is no Bedrock cost.
    await expect(answer.locator('.meta')).toContainText(/out/);
    await page.screenshot({ path: 'test-results/agent-apps-chat.png' });
  } finally {
    await app.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
