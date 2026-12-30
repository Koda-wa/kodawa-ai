import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pickModel, ready } from './helpers';
import { _electron as electron, expect, test } from '@playwright/test';

// The live meter counts time and tokens while an answer runs, and the app size follows Ctrl+Plus, Ctrl+Minus and Settings.
test('live meter while answering, and app size', async () => {
  test.setTimeout(240_000);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-e2e-'));
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  try {
    const page = await app.firstWindow();
    await ready(page);
    const zoom = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.getZoomFactor());

    // Count the notes the app plays, to see the chime when the answer is done.
    await page.evaluate(() => {
      const w = window as unknown as { notes: number };
      w.notes = 0;
      const start = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (...args: Parameters<OscillatorNode['start']>) {
        w.notes++;
        return start.apply(this, args);
      };
    });
    await pickModel(page, 'GPT-6.3 Astra');
    await page.getByRole('button', { name: /^Effort:/ }).click();
    await page.getByRole('option', { name: /^Low/ }).click();
    await page.getByPlaceholder('Message Kodawa AI').fill('Write a 12 line poem about a river, one line per line, nothing else.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const meter = page.getByRole('status', { name: 'Answer progress' });
    await expect(meter).toBeVisible({ timeout: 30_000 });
    await expect(meter).toContainText(/\d+s/);
    await expect(meter).toContainText(/↓ [1-9][\d.]*k? tokens/, { timeout: 120_000 });
    await page.screenshot({ path: 'test-results/live-meter.png' });
    const answer = page.locator('article.msg.assistant').last();
    await expect(answer.locator('.meta')).toBeVisible({ timeout: 150_000 });
    // The meter goes away with the answer; the saved message shows the exact count.
    await expect(meter).toHaveCount(0);
    await expect(answer.locator('.meta')).toContainText(/out/);
    // The done chime played its two notes.
    await expect.poll(() => page.evaluate(() => (window as unknown as { notes: number }).notes)).toBe(2);

    await page.locator('body').click();
    await page.keyboard.press('Control+Equal');
    await expect.poll(zoom).toBeCloseTo(1.1, 2);
    await page.keyboard.press('Control+Minus');
    await page.keyboard.press('Control+Minus');
    await expect.poll(zoom).toBeCloseTo(0.9, 2);
    await page.keyboard.press('Control+0');
    await expect.poll(zoom).toBeCloseTo(1, 2);

    await page.locator('.settings-btn').click();
    await page.getByRole('combobox', { name: 'App size' }).selectOption('125');
    await expect.poll(zoom).toBeCloseTo(1.25, 2);
    await page.waitForTimeout(800);
    await page.screenshot({ path: 'test-results/app-size-125.png' });
    // The size is kept for the next start.
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('kodawa.ui') ?? '{}').scale)).toBe(125);
  } finally {
    await app.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
