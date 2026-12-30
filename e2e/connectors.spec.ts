import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expandSteps, pickModel, ready } from './helpers';
import { _electron as electron, expect, test } from '@playwright/test';

// Connectors page: add a public connector that needs no account, see it connect, and let a model use its tool.
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-e2e-'));

test('a connector from the directory connects and its tools work in a chat', async () => {
  test.setTimeout(240_000);
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  try {
    const page = await app.firstWindow();
    await ready(page);
    await page.locator('.settings-btn').click();
    await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Connectors' }).click();
    await page.getByRole('searchbox', { name: 'Search apps' }).fill('deepwiki');
    const card = page.locator('.cat-card').filter({ hasText: 'DeepWiki' });
    await card.getByRole('button', { name: 'Connect' }).click();
    const row = page.locator('.conn').filter({ hasText: 'DeepWiki' });
    await expect(row).toContainText(/Connected · \d+ tools/, { timeout: 60_000 });
    await expect(card.getByRole('button', { name: 'Added' })).toBeDisabled();
    await page.getByRole('searchbox', { name: 'Search apps' }).fill('');
    await page.waitForTimeout(300);
    await page.screenshot({ path: 'test-results/connectors.png' });
    await page.getByRole('button', { name: 'Close', exact: true }).click();

    await pickModel(page, 'GPT-6.3 Astra');
    await page.getByRole('button', { name: /^Effort:/ }).click();
    await page.getByRole('option', { name: /^Low/ }).click();
    await page
      .getByPlaceholder('Message Kodawa AI')
      .fill('Call the deepwiki_read_wiki_structure tool with repoName "facebook/react". Then reply with only the word CONNECTED.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const reply = page.locator('article.msg.assistant').last();
    await expect(reply.locator('.meta')).toBeVisible({ timeout: 150_000 });
    await expandSteps(reply);
    await expect(reply.locator('.tool.done .tool-summary').first()).toContainText('DeepWiki');
    await expect(reply).toContainText('CONNECTED');
  } finally {
    await app.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
