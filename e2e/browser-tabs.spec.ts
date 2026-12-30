import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pickModel, ready } from './helpers';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';

// Tabs in the AI browser: the user opens, switches, retypes and closes tabs, and the agent keeps two pages open at once.

function frontUrl(app: ElectronApplication): Promise<string> {
  return app.evaluate(({ BrowserWindow }) => {
    const views = BrowserWindow.getAllWindows()[0]!.contentView.children as Array<Electron.View & { webContents?: Electron.WebContents }>;
    return views.find((v) => v.getVisible() && v.webContents)?.webContents?.getURL() ?? '';
  });
}

test('browser tabs for the user and for the agent', async () => {
  test.setTimeout(300_000);
  const server = http.createServer((req, res) => {
    const name = (req.url ?? '/').replace(/\W/g, '') || 'home';
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><title>Page ${name}</title><h1>Page ${name}</h1>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-e2e-'));
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  try {
    const page = await app.firstWindow();
    await ready(page);
    await page.keyboard.press('Control+Shift+P');
    const address = page.getByLabel('Address');
    const tabs = page.getByRole('tablist', { name: 'Browser tabs' }).getByRole('tab');

    await address.fill(`${base}/alpha`);
    await address.press('Enter');
    await expect(tabs).toHaveText(['Page alpha']);

    await page.getByRole('button', { name: 'New tab' }).click();
    await expect(address).toBeFocused();
    await expect(address).toHaveValue('');
    await page.keyboard.type(`${base}/beta`);
    await page.keyboard.press('Enter');
    await expect(tabs).toHaveText(['Page alpha', 'Page beta']);
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => frontUrl(app)).toContain('/beta');

    // Back to the first tab, and a new address there replaces its page.
    await tabs.nth(0).click();
    await expect.poll(() => frontUrl(app)).toContain('/alpha');
    await address.click();
    await address.fill(`${base}/gamma`);
    await address.press('Enter');
    await expect(tabs).toHaveText(['Page gamma', 'Page beta']);
    await page.screenshot({ path: 'test-results/browser-tabs.png' });

    await page.getByRole('button', { name: 'Close tab Page gamma' }).click();
    await expect(tabs).toHaveText(['Page beta']);
    await expect.poll(() => frontUrl(app)).toContain('/beta');

    // The agent keeps two pages open in a new chat.
    await page.getByRole('button', { name: 'New chat' }).click();
    await pickModel(page, 'GPT-6.3 Astra');
    await page.getByRole('button', { name: /^Effort:/ }).click();
    await page.getByRole('option', { name: /^Low/ }).click();
    await page
      .getByPlaceholder('Message Kodawa AI')
      .fill(`Open http://${base}/one in your browser. Then open http://${base}/two in a new tab, keeping the first open. Then list your browser tabs and reply with only the number of tabs.`);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const answer = page.locator('article.msg.assistant').last();
    await expect(answer.locator('.meta')).toBeVisible({ timeout: 180_000 });
    await expect(answer).toContainText('2');
    await expect(tabs).toHaveText(['Page one', 'Page two']);
    await page.screenshot({ path: 'test-results/browser-tabs-agent.png' });
  } finally {
    await app.close();
    server.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
