import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expandSteps, pickModel, ready } from './helpers';
import { _electron as electron, expect, test } from '@playwright/test';

// Models Bedrock added in December 2026: each one shows in the picker, uses a tool and answers.
const MODELS = [
  { label: 'Claude Opus 5.6', priced: true },
  { label: 'Claude Sonnet 5.6', priced: true },
  { label: 'Kimi K3.1', priced: false },
];

test('the newest Bedrock models use a tool and answer', async () => {
  test.setTimeout(600_000);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-e2e-'));
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  try {
    const page = await app.firstWindow();
    await ready(page);
    for (const { label, priced } of MODELS) {
      await test.step(label, async () => {
        await page.getByRole('button', { name: 'New chat' }).click();
        await pickModel(page, label);
        await page.getByPlaceholder('Message Kodawa AI').fill('Open https://example.com in your browser. Then reply with only the exact page title.');
        await page.getByRole('button', { name: 'Send', exact: true }).click();
        const answer = page.locator('article.msg.assistant').last();
        await expect(answer.locator('.meta')).toBeVisible({ timeout: 150_000 });
        await expandSteps(answer);
        await expect(answer.locator('.tool.done', { hasText: 'example.com' }).first()).toBeVisible();
        await expect(answer).toContainText('Example Domain');
        await expect(answer.locator('.meta')).toContainText(label);
        if (priced) await expect(answer.locator('.meta')).toContainText(/\$\d/);
      });
    }
  } finally {
    await app.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
