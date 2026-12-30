import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expandSteps, pickModel, ready, toggleTool } from './helpers';
import { _electron as electron, expect, test } from '@playwright/test';

// Uses the real Windows-MCP server with a read-only tool (DisplayInventory), approved in the chat,
// and checks that a memory the model saves shows up in Settings.
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-e2e-'));

test('desktop tool asks first, then runs; memory_save lands in Settings', async () => {
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  try {
    const page = await app.firstWindow();
    await ready(page);
    await pickModel(page, 'GPT-6.3 Astra');
    // Full access is the default; this test checks the approval path.
    await page.getByRole('button', { name: /^Permissions:/ }).click();
    await page.getByRole('option', { name: /^Ask first/ }).click();

    // 1. Desktop tool behind an approval.
    await toggleTool(page, 'Desktop');
    await expect(page.getByRole('button', { name: /^Desktop/ })).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    await expect(page.locator('.tool-pill', { hasText: 'Desktop' })).toBeVisible();
    await page.getByPlaceholder('Message Kodawa AI').fill('Use the desktop DisplayInventory tool and tell me how many displays I have. Use no other tool.');
    await page.getByRole('button', { name: 'Send' }).click();
    const allow = page.getByRole('button', { name: 'Allow' });
    await expect(allow).toBeVisible({ timeout: 90_000 });
    await allow.click();
    const answer = page.locator('article.msg.assistant').last();
    await expect(answer.locator('.meta')).toBeVisible({ timeout: 120_000 });
    await expandSteps(answer);
    await expect(answer.locator('.tool.done', { hasText: 'DisplayInventory' })).toBeVisible();
    // Any display count is fine (this PC may have one or more screens); the tool result must reach the answer.
    await expect(answer).toContainText(/\b\d+\b[^.]*display|display[^.]*\b\d+\b|one|ek/i);
    await page.screenshot({ path: 'test-results/m3-desktop.png' });

    // 2. Memory.
    await toggleTool(page, 'Desktop');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'New chat' }).click();
    await page.getByPlaceholder('Message Kodawa AI').fill('Remember this for later: my favourite code editor is VS Code. Save it as a memory.');
    await page.getByRole('button', { name: 'Send' }).click();
    const reply = page.locator('article.msg.assistant').last();
    await expect(reply.locator('.meta')).toBeVisible({ timeout: 120_000 });
    await expandSteps(reply);
    await expect(reply.locator('.tool.done', { hasText: 'Remembered' })).toBeVisible();
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Memory' }).click();
    await expect(page.locator('.memories')).toContainText('VS Code');
    await page.screenshot({ path: 'test-results/m3-settings.png' });
  } finally {
    await app.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
