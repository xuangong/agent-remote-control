// Component projects: webkit-desktop, orchard-phone-webkit, orchard-phone-chromium
import { expect, test } from '@playwright/test';

// A routine's action buttons (Test, Pause, History, Edit, Delete) never break inside a word: at a desktop details column and on a phone
// the row wraps to a second line instead, and the page does not scroll sideways.
const column = { desktop: 320, phone: undefined } as const;

for (const [width, panel] of [[1440, column.desktop], [390, column.phone]] as const) {
  test(`routine actions keep each label on one line at ${width} px`, async ({ page, viewport }) => {
    test.skip(width === 390 ? (viewport?.width ?? 0) > 430 : (viewport?.width ?? 0) <= 430, 'The width this case is written for.');
    if (width === 1440) await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/e2e/fixtures/routines.html${panel ? `?panel=${panel}` : ''}`);
    const buttons = page.locator('.lab-routines-list .lab-assistant-task-actions button');
    await expect(buttons.first()).toBeVisible();
    const broken = await buttons.evaluateAll(nodes => nodes.flatMap(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const lines = new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size;
      return lines > 1 || node.scrollWidth > node.clientWidth + 1 ? [`${node.textContent} (${lines} lines)`] : [];
    }));
    expect(broken).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}
