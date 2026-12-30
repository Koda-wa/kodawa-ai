import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { pickModel, ready } from './helpers';

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-e2e-'));

test('two chats running at once each keep their own browser page', async () => {
  test.setTimeout(400_000);
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  try {
    const page = await app.firstWindow();
    await ready(page);
    await page.getByRole('button', { name: /^Effort:/ }).click();
    await page.getByRole('option', { name: /^Low/ }).click();
    await pickModel(page, 'Claude Sonnet 5.5');
    const box = page.getByPlaceholder('Message Kodawa AI');

    // The first chat takes several steps on its page...
    await box.fill(
      'First chat. Use browser_open to open https://example.com. Then call browser_scroll down, then browser_scroll up, then browser_snapshot. Reply with only the exact page title from that last snapshot.',
    );
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.locator('article.msg.assistant.streaming')).toBeVisible();

    // ...while a second chat starts and opens another site.
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await box.fill('Second chat. Use browser_open to open https://www.iana.org/. Then call browser_snapshot. Reply with only the exact page title from that snapshot.');
    await page.getByRole('button', { name: 'Send' }).click();
    const second = page.locator('article.msg.assistant').last();
    await expect(second.locator('.meta')).toBeVisible({ timeout: 150_000 });
    expect(await second.innerText()).toMatch(/Internet Assigned Numbers Authority/i);
    // The panel shows the page of the chat on screen.
    await expect.poll(async () => (await page.evaluate(() => window.kodawa.invoke('browser:state', undefined))).url).toContain('iana.org');

    // The first chat read its own page the whole time, even while the second one browsed.
    const firstRow = page.locator('.chat-item', { hasText: 'First chat' });
    await expect(firstRow.locator('.chat-status.working')).toHaveCount(0, { timeout: 150_000 });
    await firstRow.getByRole('button').first().click();
    const first = page.locator('article.msg.assistant').last();
    await expect(first.locator('.meta')).toBeVisible({ timeout: 30_000 });
    const answer = await first.innerText();
    expect(answer).toMatch(/Example Domain/i);
    expect(answer).not.toMatch(/Internet Assigned Numbers Authority/i);
    await expect.poll(async () => (await page.evaluate(() => window.kodawa.invoke('browser:state', undefined))).url).toContain('example.com');
  } finally {
    await app.close();
  }
});
