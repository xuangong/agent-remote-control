// Component projects: webkit-desktop, webkit-mobile
import { expect, test } from '@playwright/test';

// The chat list's selection (chats-list design): a desktop list marks the chat shown beside it; a phone list, as in IM apps,
// keeps nothing selected once the person is back on it. Bot mode over the real Workbench on a recorded transport; no Relay runs.
const url = '/e2e/fixtures/window-tiles.html?tiles=3&bots=1&mode=bot&users=4';

test('the list marks the open chat beside it on a desktop and nothing after Back on a phone', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(url);
  const phone = (page.viewportSize()?.width ?? 1440) <= 760;
  const bot = page.locator('[data-workbench-mode="bot"]');
  const rows = bot.locator('[data-bot-place]');
  const scroller = bot.locator('.lab-timeline-scroll:visible');
  await rows.nth(1).click();
  await expect(scroller).toHaveCount(1);
  if (!phone) {
    await expect(rows.nth(1)).toHaveAttribute('aria-current', 'true');
    await expect(bot.locator('[data-bot-place][aria-current]')).toHaveCount(1);
    return;
  }
  // While the chat is open over the list its row stays current, as the rows of its subagents and work sessions do.
  await expect(rows.nth(1)).toHaveAttribute('aria-current', 'true');
  await bot.getByRole('button', { name: 'Back to chats' }).first().click();
  await expect(rows.nth(1)).toBeVisible();
  await expect(bot.locator('[data-bot-place][aria-current]')).toHaveCount(0);
  // The row looks like every other row: no tint is left behind.
  const background = (index: number) => rows.nth(index).evaluate(node => getComputedStyle(node).backgroundColor);
  expect(await background(1)).toBe(await background(0));
});
