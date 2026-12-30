import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { pickModel, ready } from './helpers';

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-e2e-'));

async function send(page: Page, text: string) {
  await page.getByPlaceholder('Message Kodawa AI').fill(text);
  await page.getByRole('button', { name: 'Send' }).click();
}
const lastAnswer = (page: Page) => page.locator('article.msg.assistant').last();

test('GPT-6.3 Astra asks with buttons, shows its plan in the chat and reads a picture sent while it works', async () => {
  test.setTimeout(600_000);
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  try {
    const page = await app.firstWindow();
    await ready(page);
    await pickModel(page, 'GPT-6.3 Astra');
    await page.getByRole('button', { name: /^Effort:/ }).click();
    await page.getByRole('option', { name: /^Low/ }).click();

    // 1. A question comes as buttons; a click answers it and the answer carries on.
    await send(page, 'Before you do anything else, ask me which colour theme I want for my site: dark, light or system. Then reply with only my choice in capital letters.');
    const question = page.locator('.tool.question.waiting');
    await expect(question).toBeVisible({ timeout: 150_000 });
    await expect(question.locator('.question-option')).not.toHaveCount(0);
    await question.getByRole('button', { name: /^Dark/i }).click();
    await expect(lastAnswer(page).locator('.meta')).toBeVisible({ timeout: 150_000 });
    await expect(lastAnswer(page)).toContainText('DARK');
    await expect(lastAnswer(page).locator('.question-given')).toHaveText(/dark/i);

    // 2. The plan is a task list under the answer, not a pile of tool cards.
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await send(page, 'Use plan_update to make a plan with exactly 3 steps for writing a two-line poem about rain. Update it as you go, finish all three steps, then reply with the poem.');
    const plan = page.locator('section.plan-card');
    await expect(plan).toBeVisible({ timeout: 150_000 });
    await expect(plan.locator('.plan-card-step')).toHaveCount(3);
    await expect(lastAnswer(page).locator('.meta')).toBeVisible({ timeout: 240_000 });
    await expect(plan.locator('.plan-card-head')).toHaveText('All steps done');
    await expect(page.locator('.tool-summary', { hasText: /^Plan/ })).toHaveCount(0);

    // 3. A picture sent while it works reaches it at its next step.
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await send(page, "Use shell_run to run exactly this PowerShell command: Start-Sleep -Seconds 12; 'slept'. Then answer any message I send meanwhile.");
    await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible({ timeout: 60_000 });
    await page.getByPlaceholder('Message Kodawa AI').evaluate((el) => {
      const c = document.createElement('canvas');
      c.width = c.height = 96;
      const g = c.getContext('2d')!;
      g.fillStyle = '#e01b1b';
      g.fillRect(0, 0, 96, 96);
      const bytes = Uint8Array.from(atob(c.toDataURL('image/png').split(',')[1]!), (ch) => ch.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await expect(page.locator('.attach img')).toHaveCount(1);
    await page.getByPlaceholder('Message Kodawa AI').fill('What single colour fills this picture? One word.');
    await page.getByRole('button', { name: 'Send while it works' }).click();
    await expect(page.locator('.attach')).toHaveCount(0);
    await expect(page.locator('.error')).toHaveCount(0);
    await expect(page.locator('article.msg.user .msg-images img')).toHaveCount(1, { timeout: 120_000 });
    await expect(page.getByRole('button', { name: 'Stop' })).toHaveCount(0, { timeout: 180_000 });
    const answers = (await page.locator('article.msg.assistant').allInnerTexts()).join(' ').toLowerCase();
    expect(answers).toContain('red');
  } finally {
    await app.close();
  }
});
