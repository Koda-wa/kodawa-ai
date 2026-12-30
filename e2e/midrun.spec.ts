import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pickModel, ready } from './helpers';
import { _electron as electron, expect, test } from '@playwright/test';

// A message sent while the AI works reaches it at its next step and lands in the history in the right place.
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-e2e-'));

test('messages sent while the AI works reach it and keep their place', async () => {
  test.setTimeout(240_000);
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  try {
    const page = await app.firstWindow();
    await ready(page);
    await pickModel(page, 'GPT-6.3 Astra');
    await page.getByRole('button', { name: /^Effort:/ }).click();
    await page.getByRole('option', { name: /^Low/ }).click();

    const box = page.getByPlaceholder('Message Kodawa AI');
    await box.fill("Use shell_run to run exactly this PowerShell command: Start-Sleep -Seconds 15; Write-Output ('STEP' + '-ONE'). Then reply with what it printed.");
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.locator('article.msg.assistant.streaming .tool.running')).toBeVisible({ timeout: 90_000 });

    // While the command runs: the box still sends, and the message waits for the next step.
    await box.fill('Also end your reply with the word BANANA.');
    await page.getByRole('button', { name: 'Send while it works' }).click();
    await expect(page.locator('.msg-row.queued')).toContainText('BANANA');
    await expect(box).toHaveValue('');

    // Handing the message over saves the answer so far (with its own tokens); wait for the rest to finish streaming.
    await expect(page.locator('.msg-row.assistant')).toHaveCount(2, { timeout: 150_000 });
    await expect(page.locator('article.msg.assistant.streaming')).toHaveCount(0, { timeout: 150_000 });
    const reply = page.locator('.msg-row.assistant article.msg.assistant').last();
    await expect(reply.locator('.meta')).toBeVisible();
    await expect(reply).toContainText('BANANA');
    await expect(page.locator('.msg-row.queued')).toHaveCount(0);
    // History order: the request, the answer up to the tool, the message sent while it worked, the rest of the answer.
    const roles = await page.locator('.messages > .msg-row').evaluateAll((rows) => rows.map((r) => (r.classList.contains('user') ? 'user' : 'assistant')));
    expect(roles).toEqual(['user', 'assistant', 'user', 'assistant']);
    await expect(page.locator('.msg-row.user').nth(1)).toContainText('BANANA');
    await page.screenshot({ path: 'test-results/midrun.png' });
  } finally {
    await app.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
