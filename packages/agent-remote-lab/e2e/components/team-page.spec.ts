// Component projects: webkit-desktop, orchard-phone-webkit
import { expect, test, type Page } from '@playwright/test';

// The team page and the primary bot, at desktop width and on the phone. The chief's conversation carries its team page as one card, closed to
// its title and who wrote it when; opening it shows the table inside the card, and a rewrite changes the card where it stands (it stays open, no
// second card, the conversation does not move). The bot's details list its pages read only and offer the primary switch, on and off.
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth
  && [...document.querySelectorAll('.agent-page-card, .agent-page-card table, .lab-setting-section')].every(node => node.getBoundingClientRect().right <= document.documentElement.clientWidth + 1));

test('shows the team page as one card that opens to its table and is rewritten in place', async ({ page, isMobile }, testInfo) => {
  await page.goto('/e2e/fixtures/team-page.html');
  const card = page.locator('[data-page-card]');
  // On a phone the opened page is a sheet over the screen; on a desktop it is a panel under the card.
  const reader = isMobile ? page.locator('.orchard-pinned-banner-body') : card;
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('Release 2.0 tracker');
  await expect(card).toContainText('Updated by Release tracker');
  await expect(card.locator('table')).toHaveCount(0);
  await card.getByRole('button', { name: 'Show page' }).click();
  await expect(reader.locator('table')).toBeVisible();
  await expect(reader.locator('tbody tr')).toHaveCount(2);
  expect(await fits(page)).toBe(true);
  const before = await card.boundingBox();
  const heading = await page.locator('.agent-timeline-entries').boundingBox();
  await page.evaluate(() => (window as unknown as { rewrite(): void }).rewrite());
  await expect(reader.locator('tbody tr')).toHaveCount(3);
  await expect(page.locator('[data-page-card]')).toHaveCount(1);
  await expect(card).toHaveAttribute('data-open', 'true');
  // The card keeps its place: it grew downward, and the conversation below it moved only by that growth.
  const after = await card.boundingBox();
  expect(after!.y).toBe(before!.y);
  expect(after!.x).toBe(before!.x);
  expect((await page.locator('.agent-timeline-entries').boundingBox())!.y - heading!.y).toBeGreaterThanOrEqual(0);
  expect(await fits(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('team-page-card.png'), fullPage: true });
});

test('lists a bot\'s pages in its details, read only, and marks it primary and clears the mark', async ({ page, isMobile }, testInfo) => {
  await page.goto(`/e2e/fixtures/team-page.html?view=details${isMobile ? '&surface=sheet' : ''}`);
  const pages = page.locator('[data-pages] > li');
  await expect(page.getByRole('heading', { name: 'Pages' })).toBeVisible();
  await expect(pages).toHaveCount(2);
  await expect(pages.first()).toContainText('Team page');
  await pages.first().getByRole('button').click();
  await expect(pages.first().locator('table')).toBeVisible();
  await expect(page.locator('[data-pages] textarea, [data-pages] input')).toHaveCount(0);
  await page.locator('.lab-details-tabs').getByRole('button', { name: 'Setup' }).click();
  const primary = page.getByRole('switch', { name: 'Primary assistant' });
  await primary.click();
  await expect(page.getByText('This is your primary bot.')).toBeVisible();
  await expect(primary).toHaveAttribute('aria-checked', 'true');
  await primary.click();
  await expect(primary).toHaveAttribute('aria-checked', 'false');
  expect(await page.evaluate(() => (window as unknown as { primaryMarks: boolean[] }).primaryMarks)).toEqual([true, false]);
  expect(await fits(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('team-page-details.png'), fullPage: true });
});

test('opens the page as a bounded panel on a desktop and as a sheet on a phone, with no duplicated title and no heavy overlay', async ({ page, isMobile }, testInfo) => {
  await page.goto('/e2e/fixtures/team-page.html?wide=1');
  const card = page.locator('[data-page-card]');
  await card.getByRole('button', { name: 'Show page' }).click();
  const viewport = page.viewportSize()!;
  if (isMobile) {
    const sheet = page.locator('.orchard-pinned-banner-body');
    await expect(sheet.locator('.orchard-pinned-banner-sheet-title')).toHaveText('Release 2.0 tracker');
    // The page's own first heading repeated the title; only the sheet's title shows.
    await expect(sheet.getByRole('heading', { name: 'Release 2.0 tracker' })).toHaveCount(0);
    const box = (await sheet.boundingBox())!;
    expect(box.x).toBeLessThanOrEqual(1);
    expect(box.width).toBeGreaterThanOrEqual(viewport.width - 2);
    expect(box.y + box.height).toBeGreaterThanOrEqual(viewport.height - 1);
    await sheet.locator('.orchard-pinned-banner-sheet-head').getByRole('button', { name: 'Hide page' }).click();
    await expect(sheet).toHaveCount(0);
  } else {
    const panel = card.locator('.orchard-pinned-banner-body');
    await expect(panel.getByRole('heading', { name: 'Release 2.0 tracker' })).toHaveCount(0);
    expect((await panel.boundingBox())!.height).toBeLessThanOrEqual(Math.min(viewport.height * 0.6, 480) + 1);
    await expect(page.locator('dialog')).toHaveCount(0);
    expect(await panel.evaluate(node => getComputedStyle(node).boxShadow)).not.toMatch(/\b(1[6-9]|[2-9]\d)px\s+\d+px\s+0px\s+rgb/);
  }
  await page.screenshot({ path: testInfo.outputPath('team-page-open.png') });
});

test('reads a table of up to three columns as cards on a phone and a wider one as a scrolling table, with no word cut in two', async ({ page, isMobile }, testInfo) => {
  // Three columns (the default page) and four (the wide page), each opened in the reader.
  for (const [url, cards] of [['/e2e/fixtures/team-page.html', true], ['/e2e/fixtures/team-page.html?wide=1', false]] as const) {
    await page.goto(url);
    await page.locator('[data-page-card]').getByRole('button', { name: 'Show page' }).click();
    const wrap = page.locator('.agent-markdown-table');
    await expect(wrap).toBeVisible();
    const shape = await wrap.evaluate(node => {
      const cell = node.querySelector('tbody td:last-child') as HTMLElement, row = node.querySelector('tbody tr') as HTMLElement;
      return { cards: getComputedStyle(cell).display, rowDisplay: getComputedStyle(row).display, scrolls: node.scrollWidth > node.clientWidth + 1, scrollsSideways: getComputedStyle(node).overflowX,
        fade: node.hasAttribute('data-fade-end') };
    });
    if (isMobile && cards) expect(shape).toMatchObject({ cards: 'block', rowDisplay: 'block', scrolls: false });
    else expect(shape.rowDisplay).toBe('table-row');
    if (isMobile && !cards) expect(shape).toMatchObject({ scrolls: true, fade: true, scrollsSideways: 'auto' });
    // No word is cut across two lines in a cell.
    const cut = await wrap.evaluate(node => [...node.querySelectorAll('td, th')].flatMap(cell => {
      const words: string[] = [], walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text; text = walker.nextNode()) for (const match of text.textContent!.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(text, match.index!); range.setEnd(text, match.index! + match[0].length);
        if (new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size > 1 && !/[-/]/.test(match[0])) words.push(match[0]);
      }
      return words;
    }));
    expect(cut).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`table-${cards ? 'three' : 'four'}-columns.png`) });
  }
});

test('a three-column table in the opened page is one card per row on a phone, and a table on a desktop', async ({ page, isMobile }) => {
  await page.goto('/e2e/fixtures/team-page.html?three=1');
  await page.locator('[data-page-card]').getByRole('button', { name: 'Show page' }).click();
  const wrap = page.locator('.orchard-pinned-banner-body .agent-markdown-table');
  await expect(wrap).toHaveAttribute('data-columns', '3');
  await expect(wrap).toHaveAttribute('data-cards', '');
  if (isMobile) {
    expect((await wrap.locator('thead').boundingBox())!.width).toBeLessThanOrEqual(1); // the header row is kept for screen readers only
    const rows = wrap.locator('tbody tr');
    await expect(rows).toHaveCount(3);
    expect(await rows.first().evaluate(row => getComputedStyle(row).display)).toBe('block');
    // Nothing is cut sideways: the opened page does not scroll horizontally and each cell shows inside it.
    expect(await wrap.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    const sheet = (await page.locator('.orchard-pinned-banner-body').boundingBox())!;
    for (const cell of await wrap.locator('td').all()) { const box = (await cell.boundingBox())!; expect(box.x + box.width).toBeLessThanOrEqual(sheet.x + sheet.width + 1); }
  } else {
    await expect(wrap.locator('thead')).toBeVisible();
  }
});
