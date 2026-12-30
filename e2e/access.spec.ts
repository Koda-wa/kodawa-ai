import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expandSteps, pickModel, ready } from './helpers';
import { _electron as electron, expect, test } from '@playwright/test';

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-e2e-'));

test('Full access runs commands without asking; Ask first asks; effort and skills are there', async () => {
  test.setTimeout(240_000);
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  try {
    const page = await app.firstWindow();
    await ready(page);
    await pickModel(page, 'GPT-6.3 Astra');

    // Full access is the default; Shift+Tab in the message box cycles the permission mode.
    const modeButton = page.getByRole('button', { name: /^Permissions:/ });
    await expect(modeButton).toHaveAccessibleName('Permissions: Full access');
    const box = page.getByPlaceholder('Message Kodawa AI');
    await box.click();
    await box.press('Shift+Tab');
    await expect(modeButton).toHaveAccessibleName('Permissions: Ask first');
    await box.press('Shift+Tab');
    await box.press('Shift+Tab');
    await expect(modeButton).toHaveAccessibleName('Permissions: Full access');

    await page.getByRole('button', { name: /^Effort:/ }).click();
    await page.getByRole('option', { name: /^Low/ }).click();
    await expect(page.getByRole('button', { name: /^Effort:/ })).toHaveAccessibleName('Effort: Low');

    await box.fill("Use shell_run to run exactly this PowerShell command: Write-Output ('KODAWA' + '-SHELL-OK'). Then reply with only what it printed.");
    await page.getByRole('button', { name: 'Send' }).click();
    const reply = page.locator('article.msg.assistant').last();
    await expect(reply.locator('.meta')).toBeVisible({ timeout: 150_000 });
    await expandSteps(reply);
    await expect(page.getByRole('button', { name: 'Allow' })).toHaveCount(0);
    await expect(reply.locator('.tool.done .tool-summary').first()).toContainText('Write-Output');
    await expect(reply).toContainText('KODAWA-SHELL-OK');
    await reply.locator('.tool-detail summary').first().click();
    await expect(reply.locator('.tool-detail pre').first()).toContainText('KODAWA-SHELL-OK');

    // Ask first: the command waits for Allow; Deny stops it.
    await modeButton.click();
    await page.getByRole('option', { name: /^Ask first/ }).click();
    await box.fill('Use shell_run to run this PowerShell command: Write-Output hi');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText('Run this command on your PC?')).toBeVisible({ timeout: 90_000 });
    await page.getByRole('button', { name: 'Deny' }).click();
    await expect(page.locator('article.msg.assistant').last().locator('.tool.error')).toBeVisible({ timeout: 90_000 });

    // Skills from the app and from Claude show up in Settings.
    await page.locator('.settings-btn').click();
    await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Skills' }).click();
    await expect(page.locator('.skill-list').first()).toContainText('pc-health-check');
    await expect(page.locator('.skill-list').first()).toContainText('build-and-verify');
    await page.waitForTimeout(400);
    await page.screenshot({ path: 'test-results/skills.png' });
  } finally {
    await app.close();
  }
});
