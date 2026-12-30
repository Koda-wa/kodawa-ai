import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expandSteps, pickModel, ready } from './helpers';
import { _electron as electron, expect, test } from '@playwright/test';

// Both pinned Bedrock models must use the AI's own browser to answer a question about a live page.
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-e2e-'));

test('both pinned models use the AI browser to read kodawa.dev', async () => {
  const html = await (await fetch('https://kodawa.dev')).text();
  const title = (html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] ?? '').trim();
  expect(title, 'kodawa.dev should have a <title>').not.toBe('');
  const firstWord = title.split(/\s+/)[0]!;

  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  try {
    const page = await app.firstWindow();
    await ready(page);

    for (const label of ['GPT-6.3 Astra', 'Claude Opus 5.5']) {
      await page.getByRole('button', { name: 'New chat' }).click();
      await pickModel(page, label);
      await page.getByPlaceholder('Message Kodawa AI').fill('Open https://kodawa.dev in your browser and tell me the exact page title. Quote it.');
      await page.getByRole('button', { name: 'Send' }).click();

      const answer = page.locator('article.msg.assistant').last();
      await expect(answer.locator('.meta')).toBeVisible({ timeout: 150_000 });
      await expandSteps(answer);
      await expect(answer.locator('.tool.done', { hasText: 'kodawa.dev' }).first()).toBeVisible();
      await expect(answer).toContainText(firstWord);
      await expect(answer.locator('.meta')).toContainText(label);
      // The AI opening a page brings the Browser tab of the side panel to the front.
      await expect(page.getByRole('tab', { name: /Browser/, selected: true })).toBeVisible();
      await expect(page.getByRole('region', { name: 'AI browser' })).toBeVisible();
      await expect(page.getByLabel('Address')).toHaveValue(/kodawa\.dev/);
      await page.screenshot({ path: `test-results/m2-${label.replace(/\W+/g, '-')}.png` });
      // The page is a native view, so check it rendered by capturing that view directly.
      const shot = await app.evaluate(async ({ webContents }) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL().includes('kodawa.dev'));
        if (!wc) return null;
        const img = await wc.capturePage();
        return { size: img.getSize(), png: img.toPNG().toString('base64') };
      });
      expect(shot?.size.width ?? 0).toBeGreaterThan(300);
      fs.writeFileSync(`test-results/m2-view-${label.replace(/\W+/g, '-')}.png`, Buffer.from(shot!.png, 'base64'));
    }
  } finally {
    await app.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
