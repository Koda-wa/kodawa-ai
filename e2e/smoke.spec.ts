import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { firstModels, pickModel, ready } from './helpers';
import { _electron as electron, expect, test, type Page } from '@playwright/test';

// Launches the built app against a throwaway data folder, imports the Bedrock keys from LibreChat,
// and checks that both pinned models stream an answer. Uses a few real tokens (about a cent).
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-e2e-'));

async function ask(page: Page, text: string) {
  const before = await page.locator('article.msg.assistant').count();
  await page.getByPlaceholder('Message Kodawa AI').fill(text);
  await page.getByRole('button', { name: 'Send' }).click();
  const answer = page.locator('article.msg.assistant').nth(before);
  await expect(answer.locator('.meta')).toBeVisible({ timeout: 120_000 });
  return answer;
}

test('import keys, list models, chat with both pinned models', async () => {
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  try {
    const page = await app.firstWindow();
    await ready(page);
    const first4 = await firstModels(page, 4);
    expect(first4).toEqual(['GPT-6.3 Astra', 'Claude Opus 5.6', 'Claude Fable 5.2', 'Kodava (local)']);

    await pickModel(page, 'GPT-6.3 Astra');
    const gpt = await ask(page, 'Reply with exactly: GPT OK');
    await expect(gpt).toContainText('GPT OK');
    await expect(gpt.locator('.meta')).toContainText('GPT-6.3 Astra');

    await page.getByRole('button', { name: 'New chat' }).click();
    await pickModel(page, 'Claude Opus 5.6');
    const opus = await ask(page, 'Reply with exactly: OPUS OK');
    await expect(opus).toContainText('OPUS OK');
    await expect(opus.locator('.meta')).toContainText('Claude Opus 5.6');
    await expect(opus.locator('.meta')).toContainText('$');
    await expect(page.locator('.cost')).toContainText(/Session cost \(estimate\): \$\d/);

    await expect(page.locator('.chat-item')).toHaveCount(2);
    await page.locator('.model-trigger').click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: 'test-results/model-menu.png' });
    await page.keyboard.press('Escape');
    await page.screenshot({ path: 'test-results/m1-chat.png' });
  } finally {
    await app.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
