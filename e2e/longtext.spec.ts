import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, expect, test } from '@playwright/test';

// No model calls: a chat with a huge unbroken paste (a key, a log line, base64) is written straight into a fresh profile.

test('a long paste wraps inside its bubble and folds to its first lines', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-long-'));
  const dbFile = path.join(userData, 'kodawa.sqlite');
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  let db: DatabaseSync | undefined;
  try {
    const page = await app.firstWindow();
    await expect(page.getByPlaceholder('Message Kodawa AI')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => fs.existsSync(dbFile)).toBe(true);
    db = new DatabaseSync(dbFile);
    const now = Date.now();
    const paste = `Here is the key: ${'qEcGlBVXJ94j1Iq7ZeMGdPrbBSr7JdUlB7dLDurcmWl1ZNjKh6lPA2RCekINA4yx7xEf5GDYLmIW7CMakMCB9NfTKWKu'.repeat(100)}`;
    db.prepare('INSERT INTO chats (id, title, model_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run('long-chat', 'Long paste', 'global.openai.gpt-6.3-astra', now, now);
    const add = db.prepare('INSERT INTO messages (id, chat_id, role, content, model_id, created_at) VALUES (?, ?, ?, ?, ?, ?)');
    add.run('u1', 'long-chat', 'user', paste, null, now);
    add.run('a1', 'long-chat', 'assistant', 'Got it.', 'global.openai.gpt-6.3-astra', now + 1);

    await page.reload();
    await page.getByRole('button', { name: 'Long paste', exact: true }).click();
    const bubble = page.locator('article.msg.user').first();
    await expect(bubble).toContainText('Here is the key');
    // Nothing sticks out sideways: no horizontal scrolling, and the bubble stays inside the chat.
    const list = page.locator('section.messages');
    const [scrollWidth, clientWidth] = await list.evaluate((b) => [b.scrollWidth, b.clientWidth]);
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth + 1);
    const box = (await bubble.boundingBox())!;
    const area = (await list.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(area.x + area.width + 1);
    // Folded to its first lines until opened.
    const toggle = bubble.getByRole('button', { name: /^Show all \([\d,]+ characters\)$/ });
    await expect(toggle).toBeVisible();
    const folded = box.height;
    expect(folded).toBeLessThan(500);
    await toggle.click();
    await expect(bubble.getByRole('button', { name: 'Show less' })).toBeVisible();
    expect((await bubble.boundingBox())!.height).toBeGreaterThan(folded * 2);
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
