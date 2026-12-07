// Component projects: chromium-desktop, orchard-phone-chromium, orchard-phone-webkit
import { expect, test, type Page } from '@playwright/test';

// The Chats sidebar with a bot's subagents and work sessions open, each with a title far wider than any column: every nested row fits its
// column (the title takes one line and ends in an ellipsis; tag, state and dismiss never widen the row), and neither the sidebar nor the
// page scrolls sideways. At 320 and 390 px on a phone (Chromium and WebKit) and at 1280 px on a desktop, in English and Chinese.

const url = '/e2e/fixtures/assistant-conversation.html?layout=bot&mode=bot&groups=1&team=1&subagents=1&worksessions=1&longtitles=1';
const phone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 430;

/** The widths of what would scroll sideways, and every nested or bot row's left and right edge against the viewport. */
async function measure(page: Page) {
  return page.evaluate(() => {
    const viewport = document.documentElement.clientWidth;
    const row = document.querySelector('.lab-bot-row')!;
    const scrollers: HTMLElement[] = [];
    for (let node = row.parentElement; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (/(auto|scroll)/.test(style.overflowX) || /(auto|scroll)/.test(style.overflowY)) scrollers.push(node);
    }
    const rows = [...document.querySelectorAll<HTMLElement>('[data-work-session-place], [data-subagent-place], .lab-bot-row')].filter(node => node.getClientRects().length);
    return {
      viewport, page: document.documentElement.scrollWidth,
      sidebars: scrollers.map(node => ({ scroll: node.scrollWidth, client: node.clientWidth })),
      outside: rows.flatMap(node => { const box = node.getBoundingClientRect(); return box.right > viewport + 0.5 || box.left < -0.5 ? [`${node.textContent?.slice(0, 40)} ${Math.round(box.left)}..${Math.round(box.right)}`] : []; }),
      titles: [...document.querySelectorAll<HTMLElement>('[data-work-session-place] .lab-subagent-title, [data-subagent-place] .lab-subagent-title')].map(node => ({
        oneLine: node.getClientRects().length === 1 && node.getBoundingClientRect().height < 30, ellipsis: getComputedStyle(node).textOverflow === 'ellipsis', clipped: node.scrollWidth > node.clientWidth })),
    };
  });
}

for (const locale of ['en-US', 'zh-CN'] as const) test.describe(locale, () => {
  test.use({ locale });
  test('every nested row fits its column and the sidebar never scrolls sideways', async ({ page }) => {
    const widths = phone(page) ? [320, 390] : [1280];
    for (const width of widths) {
      await page.setViewportSize({ width, height: phone(page) ? 844 : 800 });
      await page.goto(url);
      await expect(page.locator('[data-work-session-place]').first()).toBeVisible();
      await expect(page.locator('[data-subagent-place]').first()).toBeVisible();
      const found = await measure(page);
      expect(found.page, `page at ${width}`).toBeLessThanOrEqual(found.viewport);
      expect(found.sidebars.length, `a scrolling sidebar at ${width}`).toBeGreaterThan(0);
      for (const sidebar of found.sidebars) expect(sidebar.scroll, `sidebar at ${width}`).toBeLessThanOrEqual(sidebar.client);
      expect(found.outside, `rows outside the viewport at ${width}`).toEqual([]);
      // The long titles are cut to one line with an ellipsis rather than widening their row.
      expect(found.titles.length).toBeGreaterThanOrEqual(2);
      for (const title of found.titles) expect(title).toMatchObject({ oneLine: true, ellipsis: true });
      expect(found.titles.some(title => title.clipped), `a long title is clipped at ${width}`).toBe(true);
    }
  });
});
