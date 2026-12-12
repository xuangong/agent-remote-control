// Component projects: orchard-phone-chromium, orchard-phone-webkit
import { expect, test, type Locator, type Page } from '@playwright/test';

// Opening a conversation with unread replies on a phone (conversation-column V18), in Bot mode's real layout on a builder state whose
// read position is the account's: a "New messages" divider stands before the first unread reply. What fits on the screen opens at the
// latest message with the divider in view; more than a screen opens at the divider, with the way back to the latest.
const open = async (page: Page, unread: 'short' | 'long' | 'none') => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/e2e/fixtures/unread-divider.html?mode=bot&section=notes&bot=chief&unread=${unread}`);
  const scroller = page.locator('[data-workbench-mode="bot"] .lab-timeline-scroll:visible');
  await expect(scroller.locator('[data-entry-key]').first()).toBeVisible();
  return scroller;
};
/** Where the divider and a message are within the timeline's view, in pixels from its top; whether the view is at the latest message. */
const layout = (scroller: Locator, text: string) => scroller.evaluate((node, text) => {
  const top = node.getBoundingClientRect().top, bottom = node.getBoundingClientRect().bottom;
  const divider = node.querySelector('[data-unread-divider]')?.getBoundingClientRect();
  const message = [...node.querySelectorAll('.agent-timeline-entry')].find(row => row.textContent?.includes(text))?.getBoundingClientRect();
  return { divider: divider && { top: Math.round(divider.top - top), bottom: Math.round(divider.bottom - top) }, height: Math.round(bottom - top),
    message: message && { top: Math.round(message.top - top), bottom: Math.round(message.bottom - top) }, latest: Math.abs(node.scrollTop) < 2 };
}, text);

for (const locale of ['en-US', 'zh-CN'] as const) {
  test.describe(locale, () => {
    test.use({ locale });
    const words = locale === 'en-US' ? { divider: 'New messages', first: 'Release report part 1', last: 'Release report part 8', latest: 'Back to latest' }
      : { divider: '以下为新消息', first: '发布报告第 1 部分', last: '发布报告第 8 部分', latest: '回到最新' };

    test('a reply that fits on the screen opens at the latest message, with the divider above it', async ({ page }) => {
      const scroller = await open(page, 'short');
      const divider = scroller.getByRole('separator', { name: words.divider });
      await expect(divider).toHaveCount(1);
      await expect(divider).toHaveText(words.divider);
      await expect.poll(async () => (await layout(scroller, words.first)).latest).toBe(true);
      const place = await layout(scroller, words.first);
      expect(place.divider!.top).toBeGreaterThanOrEqual(0);
      expect(place.divider!.bottom).toBeLessThanOrEqual(place.message!.top);
      expect(place.message!.bottom).toBeLessThanOrEqual(place.height);
      await expect(page.getByRole('button', { name: words.latest })).toHaveCount(0);
    });

    test('more than a screen of replies opens at the divider, with the way back to the latest', async ({ page }) => {
      const scroller = await open(page, 'long');
      await expect(scroller.getByRole('separator', { name: words.divider })).toHaveCount(1);
      await expect.poll(async () => (await layout(scroller, words.first)).divider?.top, { timeout: 5_000 }).toBeGreaterThanOrEqual(0);
      const place = await layout(scroller, words.first);
      // The divider stands at the top of the view, its first reply right below it; the latest is further down.
      expect(place.divider!.top).toBeLessThan(24);
      expect(place.message!.top).toBeGreaterThanOrEqual(place.divider!.bottom);
      expect(place.latest).toBe(false);
      await expect(page.getByRole('button', { name: words.latest })).toBeVisible();
      // The way back takes the reader to the latest reply.
      await page.getByRole('button', { name: words.latest }).click();
      await expect.poll(async () => (await layout(scroller, words.last)).latest).toBe(true);
    });

    test('a conversation read to its end has no divider and opens at the latest message', async ({ page }) => {
      const scroller = await open(page, 'none');
      await expect.poll(async () => (await layout(scroller, words.first)).latest).toBe(true);
      await expect(scroller.locator('[data-unread-divider]')).toHaveCount(0);
    });
  });
}
