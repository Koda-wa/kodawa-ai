import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';

// Smoke test of the packaged app (release/win-unpacked), including the native voice engine.
const exe = path.resolve(`release/${JSON.parse(fs.readFileSync('package.json', 'utf8')).version}/win-unpacked/Kodawa AI.exe`);
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-pkg-'));

test('packaged app starts, lists models and loads the voice engine', async () => {
  test.skip(!fs.existsSync(exe), 'run npm run dist first');
  const app = await electron.launch({ executablePath: exe, env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  try {
    const page = await app.firstWindow();
    await expect(page.locator('.brand')).toBeVisible();
    // First-run setup imports the keys and seed memories on its own.
    await expect.poll(async () => (await page.evaluate(() => window.kodawa.invoke('secrets:status', undefined))).aws, { timeout: 20_000 }).toBe(true);
    const models = await page.evaluate(() => window.kodawa.invoke('models:list', { refresh: true }));
    expect(models.slice(0, 2).map((m) => m.label)).toEqual(['GPT-6.3 Astra', 'Claude Opus 5.6']);
    const memories = await page.evaluate(() => window.kodawa.invoke('memories:list', undefined));
    expect(memories.length).toBeGreaterThanOrEqual(10);
    const a = await page.evaluate(() => window.kodawa.invoke('voice:speak', { text: 'नमस्ते दोस्त', voiceId: 'hi-priyamvada' }));
    expect(a.samples.length / a.sampleRate).toBeGreaterThan(0.5);
  } finally {
    await app.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
