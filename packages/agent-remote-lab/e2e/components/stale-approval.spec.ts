// Component projects: webkit-desktop
import { expect, test } from '@playwright/test';

test('a card the session refuses as no longer pending becomes a notice with Continue, which stops the waiting turn and asks it to go on', async ({ page }) => {
  test.setTimeout(30_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/e2e/fixtures/stale-approval.html');
  const approval = page.locator('.agent-tool-approval');
  await approval.getByRole('button', { name: 'Allow', exact: true }).click();

  // No live button is left on the card: nothing can be clicked and refused again.
  await expect(approval).toHaveCount(0);
  const notice = page.locator('.agent-interaction-ended');
  await expect(notice).toContainText('no longer pending');
  await expect(notice).toContainText('work may have moved on');
  await expect(page.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { calls: string[] }).calls)).toEqual(['respond']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await notice.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { calls: string[] }).calls)).toEqual(['respond', 'cancel', 'send:Continue']);
  expect(errors).toEqual([]);
});
