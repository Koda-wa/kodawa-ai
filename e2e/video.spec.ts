import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { expandSteps, pickModel, ready } from './helpers';

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-e2e-'));

async function askAbout(page: Page, file: string): Promise<{ answer: string; steps: string }> {
  await page.locator('input[type="file"]').setInputFiles(file);
  await expect(page.locator('.attach-file')).toContainText(path.basename(file));
  await page.getByPlaceholder('Message Kodawa AI').fill('What single colour fills the attached video? Look at it first. Reply with one word.');
  await page.getByRole('button', { name: 'Send' }).click();
  const reply = page.locator('article.msg.assistant').last();
  await expect(reply.locator('.meta')).toBeVisible({ timeout: 180_000 });
  await expandSteps(reply);
  // The message shows the file it carried.
  await expect(page.locator('article.msg.user').last().locator('.msg-file')).toContainText(path.basename(file));
  return { answer: await reply.innerText(), steps: (await reply.locator('.tool-summary').allInnerTexts()).join(' | ') };
}

test('a video attached as a file is looked at by a model that sees and by one that does not', async () => {
  test.setTimeout(500_000);
  const video = path.join(userData, 'clip.mp4');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=320x240:d=3:r=25', '-pix_fmt', 'yuv420p', video]);
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  try {
    const page = await app.firstWindow();
    await ready(page);
    await page.getByRole('button', { name: /^Effort:/ }).click();
    await page.getByRole('option', { name: /^Low/ }).click();

    await pickModel(page, 'Claude Sonnet 5.5');
    const claude = await askAbout(page, video);
    expect(claude.steps).toContain('Looked at clip.mp4');
    expect(claude.answer.toLowerCase()).toContain('red');

    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await pickModel(page, 'GPT-6.3 Astra');
    const gpt = await askAbout(page, video);
    expect(gpt.steps).toContain('Looked at clip.mp4');
    expect(gpt.answer.toLowerCase()).toContain('red');
  } finally {
    await app.close();
  }
});
