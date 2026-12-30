import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';

// The packaged app finds a newer version on an update feed, downloads it, checks it and offers a restart.
// The feed here claims version 9.9.9 for this build's own installer, so nothing is installed.
const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version as string;
const dir = path.resolve(`release/${version}`);
const exe = path.join(dir, 'win-unpacked', 'Kodawa AI.exe');

test('an update downloads in the background and offers a restart', async () => {
  test.skip(!fs.existsSync(exe) || !fs.existsSync(path.join(dir, 'latest.yml')), 'Build the installer first (npm run dist).');
  test.setTimeout(240_000);
  const feed = fs.readFileSync(path.join(dir, 'latest.yml'), 'utf8').replace(/^version: .*$/m, 'version: 9.9.9');
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? '/').split('?')[0]!.slice(1));
    if (name === 'latest.yml') {
      res.writeHead(200, { 'content-type': 'text/yaml' });
      res.end(feed);
      return;
    }
    const file = path.join(dir, path.basename(name));
    if (!name || !fs.existsSync(file)) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-length': fs.statSync(file).size });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-update-'));
  const app = await electron.launch({ executablePath: exe, env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1', KODAWA_UPDATE_URL: url } });
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole('status').filter({ hasText: 'Version 9.9.9 is ready' })).toBeVisible({ timeout: 180_000 });
    await expect(page.getByRole('button', { name: 'Restart', exact: true })).toBeVisible();
    await page.screenshot({ path: 'test-results/update-ready.png' });
  } finally {
    await app.close();
    server.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
