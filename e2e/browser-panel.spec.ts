import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { ready } from './helpers';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

// The AI browser page is a native view drawn over the app, so it must sit exactly on the Browser pane and hide while
// Settings covers the pane, while the panel is resized and while another pane is in front. It must never be drawn at
// its fallback size in the window's top-left corner.

interface ViewInfo {
  visible: boolean;
  bounds: { x: number; y: number; width: number; height: number };
  zoom: number;
}

function pageView(app: ElectronApplication, port: number): Promise<ViewInfo | null> {
  return app.evaluate(({ BrowserWindow }, p) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) return null;
    const views = win.contentView.children as Array<Electron.View & { webContents?: Electron.WebContents }>;
    const v = views.find((c) => c.webContents?.getURL().includes(`:${p}`));
    return v ? { visible: v.getVisible(), bounds: v.getBounds(), zoom: win.webContents.getZoomFactor() } : null;
  }, port);
}

/** True when the native page covers the pane's page area, within a pixel of rounding. */
async function onPane(app: ElectronApplication, page: Page, port: number): Promise<boolean> {
  const view = await pageView(app, port);
  const r = await page.locator('.browser-view').evaluate((el) => {
    const b = el.getBoundingClientRect();
    return { x: b.left, y: b.top, width: b.width, height: b.height };
  });
  if (!view) return false;
  const z = view.zoom;
  const near = (a: number, b: number) => Math.abs(a - b) <= 2;
  return near(view.bounds.x, r.x * z) && near(view.bounds.y, r.y * z) && near(view.bounds.width, r.width * z) && near(view.bounds.height, r.height * z);
}

test('the browser page stays inside its pane', async () => {
  test.setTimeout(120_000);
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><title>Panel test</title><body style="background:#c00"><h1>Panel test</h1></body>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-e2e-'));
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  try {
    const page = await app.firstWindow();
    await ready(page);
    await page.keyboard.press('Control+Shift+P');
    const address = page.getByLabel('Address');
    await address.fill(`127.0.0.1:${port}`);
    await address.press('Enter');
    await expect(address).toHaveValue(new RegExp(`127\\.0\\.0\\.1:${port}`));
    await expect.poll(async () => (await pageView(app, port))?.visible).toBe(true);
    await expect.poll(() => onPane(app, page, port)).toBe(true);

    // Settings covers the pane: the page hides and keeps its place instead of jumping to the top-left corner.
    await page.locator('.settings-btn').click();
    await expect(page.getByRole('navigation', { name: 'Settings sections' })).toBeVisible();
    await expect.poll(async () => (await pageView(app, port))?.visible).toBe(false);
    expect((await pageView(app, port))?.bounds).not.toEqual({ x: 0, y: 0, width: 1024, height: 768 });
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect.poll(async () => (await pageView(app, port))?.visible).toBe(true);
    await expect.poll(() => onPane(app, page, port)).toBe(true);

    // A resize hides the page while it runs, and ends even when the pointer capture is lost without a pointerup.
    const handle = page.locator('.sidepanel-resize');
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await expect(page.locator('.app.resizing')).toHaveCount(1);
    await expect.poll(async () => (await pageView(app, port))?.visible).toBe(false);
    await handle.evaluate((el) => {
      if (el.hasPointerCapture(1)) el.releasePointerCapture(1);
    });
    await expect(page.locator('.app.resizing')).toHaveCount(0);
    await expect.poll(async () => (await pageView(app, port))?.visible).toBe(true);
    await page.mouse.up();
    await expect.poll(() => onPane(app, page, port)).toBe(true);

    // Another pane in front: the page hides; back on the Browser tab it shows on the pane again.
    await page.keyboard.press('Control+Shift+F');
    await expect(page.getByRole('tab', { name: /Files/, selected: true })).toBeVisible();
    await expect.poll(async () => (await pageView(app, port))?.visible).toBe(false);
    await page.getByRole('tab', { name: /Browser/ }).click();
    await expect.poll(async () => (await pageView(app, port))?.visible).toBe(true);
    await expect.poll(() => onPane(app, page, port)).toBe(true);
  } finally {
    await app.close();
    server.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
