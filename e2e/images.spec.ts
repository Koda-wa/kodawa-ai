import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { pickModel, ready } from './helpers';

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-e2e-'));

/** A plain red 96x96 PNG, drawn by the page itself. */
async function redPng(page: Page): Promise<string> {
  return page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = c.height = 96;
    const g = c.getContext('2d')!;
    g.fillStyle = '#e01b1b';
    g.fillRect(0, 0, 96, 96);
    return c.toDataURL('image/png').split(',')[1]!;
  });
}

async function ask(page: Page, question: string): Promise<string> {
  const box = page.getByPlaceholder('Message Kodawa AI');
  await box.fill(question);
  await page.getByRole('button', { name: 'Send' }).click();
  const reply = page.locator('article.msg.assistant').last();
  await expect(reply.locator('.meta')).toBeVisible({ timeout: 150_000 });
  return reply.innerText();
}

test('pasted and picked pictures reach a model that sees and one that does not', async () => {
  test.setTimeout(400_000);
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  try {
    const page = await app.firstWindow();
    await ready(page);
    await page.getByRole('button', { name: /^Effort:/ }).click();
    await page.getByRole('option', { name: /^Low/ }).click();
    const base64 = await redPng(page);

    // Pasted, like a screenshot from the clipboard, for a Claude model that sees it directly.
    await pickModel(page, 'Claude Sonnet 5.5');
    await page.getByPlaceholder('Message Kodawa AI').evaluate((el, b64) => {
      const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, base64);
    await expect(page.locator('.attach img')).toHaveCount(1);
    const first = await ask(page, 'What single colour fills this picture? Reply with one word.');
    expect(first.toLowerCase()).toContain('red');
    await expect(page.locator('.attach')).toHaveCount(0);
    await expect(page.locator('article.msg.user .msg-images img').first()).toHaveAttribute('src', /^kodawa-img:\/\//);

    // Picked from disk, for GPT-6.3 Astra, which gets a reading of it.
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await pickModel(page, 'GPT-6.3 Astra');
    const file = path.join(userData, 'red.png');
    fs.writeFileSync(file, Buffer.from(base64, 'base64'));
    await page.locator('input[type="file"]').setInputFiles(file);
    await expect(page.locator('.attach img')).toHaveCount(1);
    const second = await ask(page, 'What single colour fills this picture? Reply with one word.');
    expect(second.toLowerCase()).toContain('red');

    // Anything else attaches as a file: its type, name and size, kept where it is on disk.
    const text = path.join(userData, 'notes.txt');
    fs.writeFileSync(text, 'hello');
    await page.locator('input[type="file"]').setInputFiles(text);
    await expect(page.locator('.attach-file')).toContainText('notes.txt');
    await expect(page.locator('.attach-file .file-badge')).toHaveText('TXT');
    await page.getByRole('button', { name: 'Remove notes.txt' }).click();
    await expect(page.locator('.attach')).toHaveCount(0);
  } finally {
    await app.close();
  }
});
