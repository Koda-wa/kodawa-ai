import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expandSteps, pickModel, ready } from './helpers';
import { _electron as electron, expect, test } from '@playwright/test';

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-e2e-'));

test('Claude Fable 5.2 answers with tools in the app', async () => {
  test.setTimeout(240_000);
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  try {
    const page = await app.firstWindow();
    await ready(page);
    await pickModel(page, 'Claude Fable 5.2');
    await page.getByRole('button', { name: /^Effort:/ }).click();
    await page.getByRole('option', { name: /^Low/ }).click();
    await page.getByPlaceholder('Message Kodawa AI').fill("Use shell_run to run exactly: Write-Output ('FABLE' + '-TOOL-OK'). Then reply with only what it printed.");
    await page.getByRole('button', { name: 'Send' }).click();
    const reply = page.locator('article.msg.assistant').last();
    await expect(reply.locator('.meta')).toBeVisible({ timeout: 180_000 });
    await expandSteps(reply);
    await expect(reply.locator('.tool.done').first()).toBeVisible();
    await expect(reply).toContainText('FABLE-TOOL-OK');
    await expect(reply.locator('.meta')).toContainText('Claude Fable 5.2');
  } finally {
    await app.close();
  }
});
