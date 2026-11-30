// Component projects: webkit-desktop, webkit-mobile
import { expect, test, type Page } from '@playwright/test';

// The Workbench's tiles and its phone list (audit findings 10 and 22). Desktop: a tile's header is exactly an avatar, a name, one status
// chip and one menu at the widths a tile takes (280, 360, 520), with no text above it and its fold control shown only while the pointer is
// in the tile; a collapsed tile is a 48 px rail with its avatar and a tooltip, and a click expands it. Phone: a bot's workbench is a list
// screen with a large title, one segmented control and a row per piece of work, and its navigation holds no bare link and no unlabelled chip.
const tiles = (page: Page) => page.locator('.lab-window-workbench .lab-primary-group');

test.describe('desktop tiles', () => {
  test.skip(({ isMobile }) => isMobile, 'Tiles stand side by side on a desktop width.');
  test.beforeEach(({ page }) => page.setViewportSize({ width: 1440, height: 900 }));

  for (const width of [280, 360, 520]) {
    test(`a ${width} px tile's header is an avatar, a name, one chip and one menu`, async ({ page }) => {
      await page.goto(`/e2e/fixtures/window-tiles.html?tiles=3&bots=1&width=${width}&folded=tile-3`);
      const tile = tiles(page).first();
      await expect(tile).toBeVisible();
      const box = (await tile.boundingBox())!;
      expect(Math.round(box.width)).toBe(width);
      const header = tile.locator('.lab-tile-heading');
      await expect(header.locator('.lab-tile-line > .lab-tile-who .lab-tile-avatar .orchard-avatar')).toBeVisible();
      await expect(header.locator('.lab-tile-line > .lab-tile-who .lab-tile-name')).toHaveText('Tofu');
      await expect(header.locator('.lab-tile-chip')).toHaveCount(1);
      await expect(header.locator('.lab-tile-chip')).toHaveText('Idle');
      await expect(header.locator('.lab-session-heading-actions-trigger')).toBeVisible();
      // Only the identity button and the menu are controls of the header, and nothing in it is cut off the tile.
      expect(await header.locator('button:visible').evaluateAll(nodes => nodes.map(node => node.className.split(' ')[0]))).toEqual(['lab-tile-who', 'lab-session-heading-actions-trigger']);
      const inside = await header.evaluate(node => {
        const bounds = node.getBoundingClientRect();
        return [...node.querySelectorAll('.lab-tile-who, .lab-tile-chip, .lab-session-heading-actions-trigger')].every(part => { const rect = part.getBoundingClientRect(); return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1; });
      });
      expect(inside).toBe(true);
      // No text above the header: the header opens the tile.
      const top = await header.evaluate(node => node.getBoundingClientRect().top);
      expect(top - box.y).toBeLessThan(2);
      // The name gives way to the chip with an ellipsis, never the other way round.
      expect(await header.locator('.lab-tile-chip').evaluate(node => node.getBoundingClientRect().width)).toBeGreaterThan(30);
    });
  }

  test('the fold control of a tile shows while the pointer is in it', async ({ page }) => {
    await page.goto('/e2e/fixtures/window-tiles.html?tiles=3&bots=1');
    const tile = tiles(page).first();
    const fold = tile.locator('.lab-primary-group-minimize');
    await expect(fold).toHaveCSS('opacity', '0');
    await tile.hover();
    await expect(fold).toHaveCSS('opacity', '1');
  });

  test('a collapsed tile is a 48 px rail with its avatar and a tooltip, and a click expands it', async ({ page }) => {
    await page.goto('/e2e/fixtures/window-tiles.html?tiles=3&bots=1&folded=tile-3');
    const rail = tiles(page).nth(2);
    await expect(rail).toHaveAttribute('data-minimized', 'true');
    expect(Math.round((await rail.boundingBox())!.width)).toBe(48);
    await expect(rail.locator('.lab-folded-bot .orchard-avatar')).toBeVisible();
    await expect(rail.locator('.lab-folded-bot')).toHaveAttribute('title', /Mochi/);
    expect((await rail.locator('.lab-folded-bot').innerText()).trim()).toBe('');
    await rail.locator('.lab-folded-bot').click();
    await expect(rail).not.toHaveAttribute('data-minimized', 'true');
    expect((await rail.boundingBox())!.width).toBeGreaterThan(240);
  });

  test('a bot workbench keeps its header in kit buttons and its ledger beside the rail', async ({ page }) => {
    await page.goto('/e2e/fixtures/window-tiles.html?tiles=3&workbench=1');
    const header = page.locator('.lab-workbench-header');
    await expect(header.getByRole('heading', { name: 'Reviewer' })).toBeVisible();
    expect(await header.locator('button:not(.orchard-button)').count()).toBe(0);
    const toggle = header.getByRole('button', { name: 'Ledger' });
    const ledger = page.locator('.lab-workbench-ledger');
    const shown = (await toggle.getAttribute('aria-pressed')) === 'true';
    await expect(ledger).toHaveCount(shown ? 1 : 0);
    await toggle.click();
    await expect(ledger).toHaveCount(shown ? 0 : 1);
  });
});

test.describe('phone list', () => {
  test.skip(({ isMobile }) => !isMobile, 'The list is the phone\'s.');
  const open = async (page: Page) => {
    await page.goto('/e2e/fixtures/window-tiles.html?tiles=3&workbench=1');
    const close = page.locator('.lab-rail-close');
    if (await close.isVisible().catch(() => false)) await close.click();
    await expect(page.locator('.lab-workbench-overview')).toBeVisible();
  };

  test('is a list screen: a large title, one segmented control and a chevron row per session', async ({ page }) => {
    await open(page);
    const title = page.locator('.lab-workbench-overview-head h2');
    await expect(title).toHaveText('Reviewer');
    expect(await title.evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(24);
    await expect(page.locator('.lab-workbench-overview .orchard-segmented')).toHaveCount(1);
    const rows = page.locator('.lab-workbench-overview .ui-list-row');
    expect(await rows.count()).toBeGreaterThanOrEqual(3);
    for (const row of await rows.all()) await expect(row.locator('.ui-list-row-chevron')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });

  test('has no bare link and no unlabelled chip in its navigation', async ({ page }) => {
    await open(page);
    const nav = page.locator('.lab-mobile-navigation');
    // Every entry of the bar says what it is in words, and the Sessions entry is a filled button rather than a coloured word.
    for (const entry of await nav.locator('button:visible').all()) expect((await entry.innerText()).replace(/[\d\s]/g, '').length, await entry.innerHTML()).toBeGreaterThan(0);
    const sessions = nav.getByRole('button', { name: 'Open sessions' });
    expect(await sessions.evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
    // The layout control and a session's title belong to a conversation, not to this list.
    await expect(nav.locator('.lab-view-options-trigger')).toBeHidden();
    await expect(nav.locator('.lab-title-favorites')).toBeHidden();
    await expect(page.locator('.lab-workbench-overview-ledger')).toHaveCount(0);
  });
});
