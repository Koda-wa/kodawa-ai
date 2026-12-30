import { expect, type Locator, type Page } from '@playwright/test';

/**
 * Makes sure the app has Bedrock keys and a model list. First start imports the keys on its own,
 * so the Settings dialog may or may not be open when the window appears.
 */
export async function ready(page: Page): Promise<void> {
  await page.evaluate(() => localStorage.clear());
  await expect
    .poll(async () => (await page.evaluate(() => window.kodawa.invoke('secrets:status', undefined))).aws, { timeout: 20_000 })
    .toBe(true);
  await page.reload();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  if (await dialog.isVisible().catch(() => false)) await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect
    .poll(async () => (await page.evaluate(() => window.kodawa.invoke('models:list', {}))).some((m) => m.label === 'GPT-6.3 Astra'), { timeout: 30_000 })
    .toBe(true);
  await expect(page.locator('.model-trigger')).toBeVisible();
}

/** Opens every folded run of tool steps in an answer, so a test can check each step's card. */
export async function expandSteps(answer: Locator): Promise<void> {
  const folded = answer.locator('.tool-group-head[aria-expanded="false"]');
  for (let n = await folded.count(); n > 0; n--) await folded.first().click();
}

/** Chooses a model in the composer's model menu by its label. */
export async function pickModel(page: Page, label: string): Promise<void> {
  await page.locator('.model-trigger').click();
  await expect(page.locator('.model-row').first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole('option', { name: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).click();
  await expect(page.locator('.model-trigger')).toContainText(label);
}

/** Labels of the first options in the model menu, in order. */
export async function firstModels(page: Page, n: number): Promise<string[]> {
  await page.locator('.model-trigger').click();
  await expect(page.locator('.model-row').first()).toBeVisible({ timeout: 30_000 });
  const names = await page.locator('.model-row .model-name').allTextContents();
  await page.keyboard.press('Escape');
  return names.slice(0, n);
}

/** Toggles a tool group in the composer's + menu (opens the menu first when needed). */
export async function toggleTool(page: Page, name: 'Desktop' | 'Zen'): Promise<void> {
  const item = page.getByRole('button', { name: new RegExp(`^${name}`) });
  if (!(await item.isVisible().catch(() => false))) await page.getByRole('button', { name: 'Tools' }).click();
  await item.click();
}
