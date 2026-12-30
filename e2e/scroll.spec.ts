import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import type { ChatEvent, MessagePart, ToolPart } from '../src/shared/ipc-types';

// No model calls: a long chat is written straight into a fresh profile, and a finished answer is played back as the
// app's own chat events. KODAWA_EXE runs the same checks against a packaged build.

const tool = (id: string, n: number): ToolPart => ({
  type: 'tool',
  toolUseId: id,
  name: n % 4 === 0 ? 'files_read' : 'shell_run',
  title: 'Step',
  summary: `git -C C:\\work\\site grep -n step-${n} -- modules`,
  status: 'done',
  detail: `line ${n}\n`.repeat(3),
});
const answer = (prefix: string, steps: number, text: string): MessagePart[] => [
  ...Array.from({ length: steps }, (_, i) => tool(`${prefix}-${i}`, i)),
  { type: 'text', text },
];
const longText = (label: string) => `${label}\n\n${'This paragraph stands in for a long reply. '.repeat(30)}`;

async function launch(userData: string): Promise<ElectronApplication> {
  const env = { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' };
  const exe = process.env.KODAWA_EXE;
  return exe ? electron.launch({ executablePath: exe, env }) : electron.launch({ args: ['out/main/index.js'], env });
}

const fromBottom = (page: Page) => page.locator('section.messages').evaluate((b) => b.scrollHeight - b.scrollTop - b.clientHeight);

test('folds long runs of steps and stays at the bottom when an answer finishes', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-scroll-'));
  const dbFile = path.join(userData, 'kodawa.sqlite');
  const app = await launch(userData);
  let db: DatabaseSync | undefined;
  try {
    const page = await app.firstWindow();
    await expect(page.getByPlaceholder('Message Kodawa AI')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => fs.existsSync(dbFile)).toBe(true);

    // A chat with twelve earlier answers, so the list scrolls.
    db = new DatabaseSync(dbFile);
    const chatId = 'scroll-test-chat';
    const now = Date.now() - 60_000;
    db.prepare('INSERT INTO chats (id, title, model_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(chatId, 'Scroll test', 'global.openai.gpt-6.3-astra', now, now);
    const add = db.prepare('INSERT INTO messages (id, chat_id, role, content, model_id, parts, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (let i = 0; i < 12; i++) {
      add.run(`u${i}`, chatId, 'user', `Question ${i}`, null, null, now + i * 2);
      const parts = answer(`a${i}`, i === 11 ? 30 : 2, longText(`Answer ${i}`));
      add.run(`a${i}`, chatId, 'assistant', `Answer ${i}`, 'global.openai.gpt-6.3-astra', JSON.stringify(parts), now + i * 2 + 1);
    }

    await page.reload();
    await page.getByRole('button', { name: 'Scroll test', exact: true }).click();
    const last = page.locator('article.msg.assistant').last();
    await expect(last).toContainText('Answer 11');
    // A long chat opens at its newest message.
    await expect.poll(() => fromBottom(page)).toBeLessThan(4);
    const fold = last.locator('.tool-group');
    if (!process.env.KODAWA_EXE) {
      // Thirty steps are one folded line; two steps stay as cards.
      await expect(fold).toHaveCount(1);
      await expect(fold.locator('.tool-group-head')).toContainText('30 steps');
      await expect(fold.locator('.tool-group-head')).toContainText('22 commands, 8 files read');
      await expect(fold.locator('.tool')).toHaveCount(0);
      await expect(page.locator('article.msg.assistant').first().locator('.tool')).toHaveCount(2);
      await fold.locator('.tool-group-head').click();
      await expect(fold.locator('.tool')).toHaveCount(30);
      await fold.locator('.tool-group-head').click();
      await expect(fold.locator('.tool')).toHaveCount(0);
    }
    // Back at the bottom, the way a reader scrolls down again.
    await page.locator('section.messages').evaluate((b) => b.scrollTo({ top: b.scrollHeight }));
    await expect.poll(() => fromBottom(page)).toBeLessThan(4);

    // A new answer streams in with forty steps, is saved, then finishes.
    const send = (events: ChatEvent[]) =>
      app.evaluate(({ BrowserWindow }, list) => {
        const win = BrowserWindow.getAllWindows()[0]!;
        for (const e of list) win.webContents.send('chat:event', e);
      }, events);
    add.run('u12', chatId, 'user', 'One more question', null, null, now + 40);
    const live = answer('live', 40, longText('Final answer'));
    await send([
      { chatId, type: 'start', messageId: '' },
      ...live.filter((p): p is ToolPart => p.type === 'tool').map((part) => ({ chatId, type: 'tool' as const, part })),
      { chatId, type: 'delta', text: (live[live.length - 1] as { text: string }).text },
    ]);
    await expect(page.locator('article.msg.assistant.streaming')).toContainText('Final answer');
    await expect.poll(() => fromBottom(page)).toBeLessThan(4);

    add.run('a12', chatId, 'assistant', 'Final answer', 'global.openai.gpt-6.3-astra', JSON.stringify(live), now + 41);
    await send([{ chatId, type: 'done', messageId: 'a12', inputTokens: 1000, outputTokens: 100 }]);
    await expect(page.locator('article.msg.assistant.streaming')).toHaveCount(0);
    await expect(page.locator('article.msg.assistant').last()).toContainText('Final answer');
    // The finished answer is still where the reader was: at the bottom, not far up the chat.
    const gap = await fromBottom(page);
    console.log(`distance from the bottom after the answer finished: ${Math.round(gap)} px`);
    expect(gap).toBeLessThan(4);
  } finally {
    db?.close();
    await app.close();
    // Windows can hold the profile's files for a moment after the app quits; a leftover temp folder is harmless.
    try {
      fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch {
      // Left for the system's temp cleanup.
    }
  }
});
