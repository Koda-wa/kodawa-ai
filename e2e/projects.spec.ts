import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pickModel, ready } from './helpers';
import { _electron as electron, expect, test } from '@playwright/test';

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-e2e-'));

test('sidebar groups chats by project; drag to move; groups collapse', async () => {
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  try {
    const page = await app.firstWindow();
    await ready(page);
    await pickModel(page, 'GPT-6.3 Astra');

    // A loose chat first.
    await page.getByPlaceholder('Message Kodawa AI').fill('Reply with exactly: LOOSE');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.locator('article.msg.assistant .meta')).toBeVisible({ timeout: 90_000 });

    // New project, then a chat inside it.
    await page.getByRole('button', { name: 'New project' }).click();
    await page.getByLabel('Project name').fill('Kodawa');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page.locator('.in-project')).toHaveText('in Kodawa');
    await page.getByPlaceholder('Message Kodawa AI').fill('Reply with exactly: INSIDE');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.locator('article.msg.assistant .meta')).toBeVisible({ timeout: 90_000 });
    const group = page.locator('.group', { has: page.getByRole('button', { name: 'Kodawa', exact: false }) }).first();
    await expect(group.locator('.chat-item')).toHaveCount(1);

    // Drag the loose chat into the project.
    const loose = page.locator('.chat-item', { hasText: 'LOOSE' });
    await loose.dragTo(group.locator('.group-head'));
    await expect(group.locator('.chat-item')).toHaveCount(2);

    // Collapse shows the count instead of the chats.
    await group.locator('.group-toggle').click();
    await expect(group.locator('.chat-item')).toHaveCount(0);
    await expect(group.locator('.count')).toHaveText('2');
    await group.locator('.group-toggle').click();
    await page.screenshot({ path: 'test-results/projects.png' });
  } finally {
    await app.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
