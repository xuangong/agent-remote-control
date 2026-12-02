// Component projects: webkit-desktop, orchard-phone-webkit, orchard-phone-chromium
import { expect, test } from '@playwright/test';

// A routine card's buttons (Run test, the menu, Copy, New routine) never break inside a word and never leave the card: at a desktop details
// column and on a phone the foot wraps whole buttons instead, and the page does not scroll sideways. The webhook address stays on one line.
const column = { desktop: 320, phone: undefined } as const;

for (const [width, panel] of [[1440, column.desktop], [390, column.phone]] as const) {
  test(`routine buttons keep each label on one line at ${width} px`, async ({ page, viewport }) => {
    test.skip(width === 390 ? (viewport?.width ?? 0) > 430 : (viewport?.width ?? 0) <= 430, 'The width this case is written for.');
    if (width === 1440) await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/e2e/fixtures/routines.html${panel ? `?panel=${panel}` : ''}`);
    const buttons = page.locator('.lab-routines button:not([role="switch"])');
    await expect(buttons.first()).toBeVisible();
    const broken = await buttons.evaluateAll(nodes => nodes.flatMap(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      // Rects of one line (an icon and its label) can differ by a fraction of a pixel; a new line starts at least half a line lower.
      const tops = [...range.getClientRects()].map(rect => rect.top).sort((a, b) => a - b);
      const lines = tops.filter((top, index) => index === 0 || top - tops[index - 1]! > 8).length;
      const card = node.closest('li, .lab-routines')!.getBoundingClientRect(), box = node.getBoundingClientRect();
      return lines > 1 || node.scrollWidth > node.clientWidth + 1 || box.right > card.right + 1 ? [`${node.textContent} (${lines} lines)`] : [];
    }));
    expect(broken).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });

  test(`a new webhook address is one line with its Copy button beside it at ${width} px`, async ({ page, viewport }) => {
    test.skip(width === 390 ? (viewport?.width ?? 0) > 430 : (viewport?.width ?? 0) <= 430, 'The width this case is written for.');
    if (width === 1440) await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/e2e/fixtures/routines.html?empty${panel ? `&panel=${panel}` : ''}`);
    await page.getByRole('button', { name: 'New routine', exact: true }).click();
    const form = page.getByRole('form', { name: 'New routine' });
    await form.getByLabel('Name').fill('Deploy failed');
    await form.getByLabel('When').selectOption('event');
    await form.getByRole('button', { name: 'Save', exact: true }).click();
    const group = page.getByRole('group', { name: 'Webhook address' });
    const field = group.getByRole('textbox'), copy = group.getByRole('button', { name: 'Copy', exact: true });
    await expect(field).toBeVisible();
    const [fieldBox, copyBox] = [await field.boundingBox(), await copy.boundingBox()];
    expect(Math.abs(fieldBox!.y + fieldBox!.height / 2 - (copyBox!.y + copyBox!.height / 2))).toBeLessThan(4);
    expect(copyBox!.x).toBeGreaterThan(fieldBox!.x + fieldBox!.width - 1);
    expect(await copy.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}
