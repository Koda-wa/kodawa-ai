import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, expect, test } from '@playwright/test';
import type { ChatEvent, ToolPart } from '../src/shared/ipc-types';

// No model calls: chats are written into a fresh profile and their answers are played back as the app's own events.

test('the sidebar shows which chats are working, waiting for an OK or have a new reply', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-status-'));
  const dbFile = path.join(userData, 'kodawa.sqlite');
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  let db: DatabaseSync | undefined;
  try {
    const page = await app.firstWindow();
    await expect(page.getByPlaceholder('Message Kodawa AI')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => fs.existsSync(dbFile)).toBe(true);
    db = new DatabaseSync(dbFile);
    const now = Date.now();
    const chat = db.prepare('INSERT INTO chats (id, title, model_id, created_at, updated_at, project_id) VALUES (?, ?, ?, ?, ?, ?)');
    db.prepare('INSERT INTO projects (id, name, folder, created_at) VALUES (?, ?, ?, ?)').run('p1', 'Side project', null, now);
    chat.run('open-chat', 'Open chat', 'global.openai.gpt-6.3-astra', now, now + 3, null);
    chat.run('bg-chat', 'Background chat', 'global.openai.gpt-6.3-astra', now, now + 2, null);
    chat.run('proj-chat', 'Chat in a project', 'global.openai.gpt-6.3-astra', now, now + 1, 'p1');

    await page.reload();
    await page.getByRole('button', { name: 'Open chat', exact: true }).click();
    const send = (events: ChatEvent[]) =>
      app.evaluate(({ BrowserWindow }, list) => {
        const win = BrowserWindow.getAllWindows()[0]!;
        for (const e of list) win.webContents.send('chat:event', e);
      }, events);
    const row = page.locator('.chat-item', { hasText: 'Background chat' });
    const step: ToolPart = { type: 'tool', toolUseId: 't1', name: 'shell_run', title: 'Command', summary: 'git status', status: 'waiting' };

    await send([{ chatId: 'bg-chat', type: 'start', messageId: '' }]);
    await expect(row.getByRole('img', { name: 'Working' })).toBeVisible();
    await send([{ chatId: 'bg-chat', type: 'approval', part: step }]);
    await expect(row.getByRole('img', { name: 'Waiting for your OK' })).toBeVisible();
    await send([{ chatId: 'bg-chat', type: 'tool', part: { ...step, status: 'done' } }]);
    await expect(row.getByRole('img', { name: 'Working' })).toBeVisible();
    await send([{ chatId: 'bg-chat', type: 'done', messageId: '', inputTokens: 10, outputTokens: 2 }]);
    await expect(row.getByRole('img', { name: 'New reply' })).toBeVisible();

    // The project is folded, so its row carries the mark of the chat inside it.
    await send([{ chatId: 'proj-chat', type: 'start', messageId: '' }]);
    const group = page.locator('.group-toggle', { hasText: 'Side project' });
    await expect(group).toHaveAttribute('aria-expanded', 'false');
    await expect(group.getByRole('img', { name: 'Working' })).toBeVisible();

    // The open chat never marks itself, and opening a chat clears its new-reply mark.
    await send([{ chatId: 'open-chat', type: 'start', messageId: '' }, { chatId: 'open-chat', type: 'done', messageId: '', inputTokens: 1, outputTokens: 1 }]);
    await expect(page.locator('.chat-item', { hasText: 'Open chat' }).locator('.chat-status')).toHaveCount(0);
    await row.getByRole('button', { name: 'Background chat', exact: true }).click();
    await expect(row.locator('.chat-status')).toHaveCount(0);
  } finally {
    db?.close();
    await app.close();
    try {
      fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch {
      // Left for the system's temp cleanup.
    }
  }
});
