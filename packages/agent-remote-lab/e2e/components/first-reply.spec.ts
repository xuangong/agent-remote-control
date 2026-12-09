// Component projects: orchard-phone-chromium
import { expect, test, type Page } from '@playwright/test';

// The first-reply line of a bot's status log, on builder states (no Relay): how long the person waits for the bot's first word, as one
// quiet line under its presence, in English and Chinese, at the phone's 390 px and on the desktop. A bot with no measured turn shows none.
const FIXTURE = '/e2e/fixtures/presence.html';
const WORDS = {
  'en-US': { log: 'Status log', line: 'First reply: median 3 s, p90 8 s', hint: /last 27 turns.*2 s/ },
  'zh-CN': { log: '状态记录', line: '首次回复：中位 3 秒，p90 8 秒', hint: /最近 27 轮.*2 秒/ },
} as const;

const open = async (page: Page, state: string, log: string) => {
  const phone = (page.viewportSize()?.width ?? 1440) <= 760;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`${FIXTURE}?view=details&state=${state}&width=${phone ? page.viewportSize()!.width : 380}`);
  await expect(page.getByRole('heading', { name: log })).toBeVisible();
};

for (const locale of ['en-US', 'zh-CN'] as const) {
  test.describe(`first reply ${locale}`, () => {
    test.use({ locale });
    const words = WORDS[locale];

    test('shows the median and p90 wait as one quiet line under the presence, inside the details, with the count and last wait in its hint', async ({ page }) => {
      await open(page, 'online', words.log);
      const line = page.locator('.lab-status-now [data-first-reply]');
      await expect(line).toHaveText(words.line);
      await expect(line).toHaveAttribute('title', words.hint);
      // Below the presence line, never beside or above it.
      const presence = await page.locator('.lab-status-now-line').boundingBox(), box = await line.boundingBox(), details = await page.locator('.lab-assistant-details').boundingBox();
      expect(box!.y).toBeGreaterThanOrEqual(presence!.y + presence!.height - 1);
      // Inside the details column, on one line at both sizes.
      expect(box!.x).toBeGreaterThanOrEqual(details!.x);
      expect(box!.x + box!.width).toBeLessThanOrEqual(details!.x + details!.width + 0.5);
      const [lineHeight, fontSize, chipSize, color, chipColor] = await line.evaluate(node => {
        const style = getComputedStyle(node), chip = getComputedStyle(document.querySelector('.lab-status-chip strong')!);
        return [parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.6, parseFloat(style.fontSize), parseFloat(chip.fontSize), style.color, chip.color];
      });
      expect(box!.height).toBeLessThan(lineHeight * 1.5);
      // Unobtrusive: caption size and the secondary text colour, quieter than the presence.
      expect(fontSize).toBeLessThan(chipSize);
      expect(color).not.toBe(chipColor);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });

    test('shows no first-reply line for a bot with no measured turn', async ({ page }) => {
      await open(page, 'dormant', words.log);
      await expect(page.locator('.lab-status-now-line')).toBeVisible();
      await expect(page.locator('[data-first-reply]')).toHaveCount(0);
    });
  });
}
