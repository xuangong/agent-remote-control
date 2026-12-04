// Component projects: webkit-desktop, orchard-phone-webkit
import { expect, test } from '@playwright/test';

const calls = (page: import('@playwright/test').Page) => page.evaluate(() => (window as unknown as { calls: string[] }).calls);

test('a choice for the chain that is refused without effect says on the card why and that nothing happened, with no toast and every button live', async ({ page }) => {
  test.setTimeout(30_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/e2e/fixtures/chain-approval-refusal.html');
  const card = page.locator('.agent-tool-approval');
  await card.getByRole('button', { name: 'Allow for this chain in this folder', exact: true }).click();

  const note = card.getByRole('alert');
  await expect(note).toHaveText('No chain to allow for yet. Nothing changed; you can choose again.');
  await expect(page.locator('.lab-toast-region')).toHaveText('');
  for (const name of ['Allow', 'Allow for this chain in this folder', 'Not now']) await expect(card.getByRole('button', { name, exact: true })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  // The same choice again goes through: the refusal left nothing behind, and the note is gone.
  await card.getByRole('button', { name: 'Allow for this chain in this folder', exact: true }).click();
  await expect.poll(() => calls(page)).toEqual(['chain', 'chain']);
  await expect(card.getByRole('alert')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test.describe('in Chinese', () => {
  test.use({ locale: 'zh-CN' });
  test('tells the reason and that nothing happened in Chinese', async ({ page }) => {
    await page.goto('/e2e/fixtures/chain-approval-refusal.html?code=chain_approval_limit');
    const card = page.locator('.agent-tool-approval');
    await card.getByRole('button', { name: '本次协作链、此文件夹内一律允许', exact: true }).click();
    await expect(card.getByRole('alert')).toHaveText('这条协作链的长期允许已经到上限。没有生效，可以重新选择。');
    await expect(page.locator('.lab-toast-region')).toHaveText('');
    await expect(card.getByRole('button', { name: '本次协作链、此文件夹内一律允许', exact: true })).toBeEnabled();
  });
});
