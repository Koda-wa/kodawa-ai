import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { pickModel, ready } from './helpers';

// No model calls: chats are written into a fresh profile, then switched between in the app.

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-prefs-'));
const launch = () => electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });

const effortOf = (page: Page) => page.getByRole('button', { name: /^Effort:/ });
async function setEffort(page: Page, label: string) {
  await effortOf(page).click();
  await page.getByRole('option', { name: new RegExp(`^${label}`) }).click();
  await expect(effortOf(page)).toHaveAccessibleName(`Effort: ${label}`);
}
const open = (page: Page, title: string) => page.getByRole('button', { name: title, exact: true }).click();

test('each chat keeps its own model, effort and draft, also after a restart', async () => {
  test.setTimeout(240_000);
  let app: ElectronApplication = await launch();
  try {
    let page = await app.firstWindow();
    await ready(page);
    const db = new DatabaseSync(path.join(userData, 'kodawa.sqlite'));
    const now = Date.now();
    const add = db.prepare('INSERT INTO chats (id, title, model_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)');
    add.run('chat-a', 'Chat A', 'global.openai.gpt-6.3-astra', now, now + 3);
    add.run('chat-b', 'Chat B', 'global.openai.gpt-6.3-astra', now, now + 2);
    add.run('chat-old', 'Old chat', 'global.openai.gpt-6.3-astra', now, now + 1);
    db.close();
    // As on the first start after the update: chats from before get their own copy of the shared settings.
    await page.evaluate(() => localStorage.removeItem('kodawa.prefsPerChat'));
    await page.reload();
    const box = page.getByPlaceholder('Message Kodawa AI');

    await open(page, 'Chat A');
    await pickModel(page, 'Claude Sonnet 5.5');
    await setEffort(page, 'Max');
    await box.fill('draft for A');

    await open(page, 'Chat B');
    await expect(page.locator('.model-trigger')).toContainText('GPT-6.3 Astra');
    await expect(effortOf(page)).toHaveAccessibleName('Effort: High');
    await expect(box).toHaveValue('');
    await setEffort(page, 'Low');
    await box.fill('draft for B');

    await open(page, 'Chat A');
    await expect(page.locator('.model-trigger')).toContainText('Claude Sonnet 5.5');
    await expect(effortOf(page)).toHaveAccessibleName('Effort: Max');
    await expect(box).toHaveValue('draft for A');

    await open(page, 'Chat B');
    await expect(effortOf(page)).toHaveAccessibleName('Effort: Low');
    await expect(box).toHaveValue('draft for B');

    // A chat nobody touched keeps the settings it had, whatever was changed in other chats.
    await open(page, 'Old chat');
    await expect(page.locator('.model-trigger')).toContainText('GPT-6.3 Astra');
    await expect(effortOf(page)).toHaveAccessibleName('Effort: High');
    await expect(box).toHaveValue('');

    // The settings are saved with the chats.
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await expect(page.locator('.model-trigger')).toBeVisible({ timeout: 30_000 });
    await open(page, 'Chat A');
    await expect(page.locator('.model-trigger')).toContainText('Claude Sonnet 5.5');
    await expect(effortOf(page)).toHaveAccessibleName('Effort: Max');
    await open(page, 'Chat B');
    await expect(page.locator('.model-trigger')).toContainText('GPT-6.3 Astra');
    await expect(effortOf(page)).toHaveAccessibleName('Effort: Low');
  } finally {
    await app.close();
  }
});
