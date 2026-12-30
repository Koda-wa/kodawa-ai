import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pickModel, ready } from './helpers';
import { _electron as electron, expect, test } from '@playwright/test';

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-e2e-'));

test('Koda reacts to clicks and to a chat, and can be hidden', async () => {
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  try {
    const page = await app.firstWindow();
    await ready(page);
    const koda = page.locator('.koda');
    await expect(koda).toBeVisible();
    await expect(koda).toHaveAttribute('data-mood', 'idle');

    // It stands on top of the composer.
    // Koda re-snaps when the layout settles (models load, the composer resizes), so poll.
    await expect
      .poll(async () => {
        const k = await koda.boundingBox();
        const c = await page.locator('.composer-wrap').boundingBox();
        return k && c ? Math.abs(k.y + k.height - (c.y + 6)) : 99;
      }, { timeout: 8000 })
      .toBeLessThan(2);

    await page.locator('.koda-hit').click();
    await expect(koda).toHaveAttribute('data-mood', 'poke');
    await expect(page.locator('.koda-bubble')).toBeVisible();
    for (let i = 0; i < 4; i++) await page.locator('.koda-hit').click({ delay: 20 });
    await expect(koda).toHaveAttribute('data-mood', 'dizzy');
    await page.screenshot({ path: 'test-results/koda-dizzy.png' });

    // Moods follow the chat: busy while the answer streams, happy when it is done.
    await expect(koda).toHaveAttribute('data-mood', 'idle');
    await page.evaluate(() => {
      const w = window as unknown as { moods: string[] };
      w.moods = [];
      const el = document.querySelector('.koda')!;
      new MutationObserver(() => w.moods.push(el.getAttribute('data-mood') ?? '')).observe(el, { attributes: true, attributeFilter: ['data-mood'] });
    });
    await pickModel(page, 'GPT-6.3 Astra');
    await page.getByPlaceholder('Message Kodawa AI').fill('Reply with exactly: KODA OK');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(koda).toHaveAttribute('data-mood', 'happy', { timeout: 90_000 });
    await page.screenshot({ path: 'test-results/koda-happy.png' });
    const moods = await page.evaluate(() => (window as unknown as { moods: string[] }).moods);
    expect(moods.some((m) => m === 'think' || m === 'write')).toBe(true);

    // The Settings switch hides it.
    await page.locator('.settings-btn').click();
    await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'General' }).click();
    await page.getByLabel('Show Koda').uncheck();
    await expect(koda).toHaveCount(0);
    await page.getByLabel('Show Koda').check();
    await expect(koda).toHaveCount(1);
  } finally {
    await app.close();
  }
});
