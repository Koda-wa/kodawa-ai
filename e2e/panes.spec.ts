import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pickModel, ready } from './helpers';
import { _electron as electron, expect, test } from '@playwright/test';

// The side panel with a real model: plan, file changes with revert, terminal, files, pins, fork and side chat.
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-e2e-'));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-panes-'));
const target = path.join(work, 'hello.txt').replace(/\\/g, '/');
const shots = path.resolve('test-results');

test('side panel panes, message actions and side chat work in the app', async () => {
  test.setTimeout(420_000);
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  try {
    const page = await app.firstWindow();
    await ready(page);
    await pickModel(page, 'GPT-6.3 Astra');
    await page.getByRole('button', { name: /^Effort:/ }).click();
    await page.getByRole('option', { name: /^Low/ }).click();

    const box = page.getByPlaceholder('Message Kodawa AI');
    await box.fill(
      `Do exactly this, in order: 1) call plan_update with two steps, "Write the file" in_progress and "Report back" pending. ` +
        `2) call files_write to create ${target} with the content "hello panes". 3) call plan_update with both steps completed. ` +
        `4) reply with only the word DONE.`,
    );
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const reply = page.locator('article.msg.assistant').last();
    await expect(reply.locator('.meta')).toBeVisible({ timeout: 180_000 });
    await expect(reply).toContainText('DONE');
    expect(fs.readFileSync(target, 'utf8')).toBe('hello panes');

    // Changes: Ctrl+Shift+D shows the new file with its diff; Revert removes the file the AI created.
    await page.keyboard.press('Control+Shift+D');
    const change = page.locator('.change').filter({ hasText: 'hello.txt' });
    await expect(change).toBeVisible();
    await expect(change.locator('.change-count')).toContainText('+1');
    await change.locator('.change-row').click();
    await expect(change.locator('.diff-line.add')).toContainText('hello panes');
    await page.screenshot({ path: path.join(shots, 'pane-changes.png') });
    await change.getByRole('button', { name: 'Revert' }).click();
    await expect.poll(() => fs.existsSync(target)).toBe(false);
    await expect(page.locator('.change')).toHaveCount(0);

    // Plan, from the + menu, shows both steps done.
    await page.getByRole('button', { name: 'Open a pane' }).click();
    await expect(page.getByRole('menuitemcheckbox', { name: /Plan/ })).toContainText('2/2');
    await page.getByRole('menuitemcheckbox', { name: /Plan/ }).click();
    await expect(page.locator('.pane-summary')).toContainText('2 of 2 done');
    await expect(page.locator('.plan-step.completed')).toHaveCount(2);

    // Terminal: cd carries over to the next command.
    await page.keyboard.press('Control+Backquote');
    const term = page.getByRole('textbox', { name: 'Terminal command' });
    await expect(term).toBeFocused();
    await term.fill(`cd '${work}'`);
    await term.press('Enter');
    await expect(page.locator('.terminal-in .t-prompt')).toContainText(path.basename(work));
    await term.fill("Write-Output ('TERM' + '-OK'); (Get-Location).Path");
    await term.press('Enter');
    await expect(page.locator('.terminal-out')).toContainText('TERM-OK');
    await expect(page.locator('.terminal-out')).toContainText(path.basename(work));
    await page.screenshot({ path: path.join(shots, 'pane-terminal.png') });

    // Files: the tree lists the home folder.
    await page.keyboard.press('Control+Shift+F');
    await expect(page.locator('.files-root')).toContainText(os.homedir());
    await expect(page.locator('.tree-row').first()).toBeVisible();
    await expect(page.getByRole('tab')).toHaveCount(4);

    // Message actions: copy, pin, then fork from the first message.
    const last = page.locator('.msg-row.assistant').last();
    await last.hover();
    await last.getByRole('button', { name: 'Copy message' }).click();
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toContain('DONE');
    await last.getByRole('button', { name: 'Pin message' }).click();
    await expect(page.locator('.pinned-strip .pin-chip')).toHaveCount(1);
    await expect(last.locator('.act-time')).toHaveText(/Just now|min ago/);

    // Side chat about this chat, opened from the message.
    await last.getByRole('button', { name: 'Ask in side chat' }).click();
    const side = page.getByRole('textbox', { name: 'Side chat message' });
    await expect(side).toBeFocused();
    await expect(side).toHaveValue(/^> /);
    await side.fill('Which file did the main chat create? Answer with only the file name.');
    await page.getByRole('button', { name: 'Send in side chat' }).click();
    await expect(page.locator('.side-messages article.msg.assistant').last()).toContainText('hello.txt', { timeout: 120_000 });
    await page.screenshot({ path: path.join(shots, 'pane-side.png') });
    // Side chats stay out of the sidebar.
    await expect(page.locator('.chat-item')).toHaveCount(1);

    const first = page.locator('.msg-row.user').first();
    await first.hover();
    await first.getByRole('button', { name: 'Fork from this message' }).click();
    await expect(page.locator('.chat-item')).toHaveCount(2);
    await expect(page.locator('.chat-title')).toContainText('(fork)');
    await expect(page.locator('.msg-row')).toHaveCount(1);
  } finally {
    await app.close();
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  }
});
