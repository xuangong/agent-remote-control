// Component projects: webkit-desktop, webkit-mobile
import { expect, test, type Page } from '@playwright/test';

// Every Settings page on one layout grid: each block of a card starts on the card inset, the price table is a table on a desktop and
// cards on a phone, nothing scrolls sideways at 320 to 1440 px, the segmented control keeps its labels at 768 px, and "1 run" reads
// right in English and Chinese. The pages are the real ones over in-memory services (fixtures/settings-page.tsx).
const open = async (page: Page, query: string) => { await page.goto(`/e2e/fixtures/settings-page.html?${query}`); await page.locator('.lab-settings-body, .lab-settings-me').first().waitFor(); await page.waitForLoadState('networkidle'); };
const groups = ['general', 'assistants', 'computers', 'privacy', 'advanced', 'account'] as const;

for (const group of groups) {
  test(`${group}: every block of a card starts on the card inset`, async ({ page }) => {
    await open(page, `group=${group}`);
    await expect(page.locator('.lab-setting-card').first()).toBeVisible();
    const off = await page.locator('.lab-setting-card').evaluateAll(cards => cards.flatMap(card => {
      const edge = card.getBoundingClientRect().left + 16;
      return [...card.children].filter(child => (child as HTMLElement).dataset.inset && child.tagName !== 'DETAILS').map(child => {
        const style = getComputedStyle(child);
        return { name: `${child.className}`, start: Math.round(child.getBoundingClientRect().left + parseFloat(style.paddingLeft) - edge) };
      }).filter(item => item.start !== 0);
    }));
    expect(off).toEqual([]);
  });

  test(`${group}: the page does not scroll sideways at 320, 390, 768 and 1440 px`, async ({ page }) => {
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await open(page, `group=${group}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${group} at ${width}`).toBe(true);
      expect(await page.locator('.lab-setting-card *').evaluateAll(items => items.filter(item => !item.closest('thead') && item.getBoundingClientRect().width > 0 && item.getBoundingClientRect().right > innerWidth + 1).map(item => `${item.tagName}.${item.className}`)), `${group} at ${width}`).toEqual([]);
    }
  });
}

test('the price list is a table on a desktop and cards on a phone, its label and value apart', async ({ page }) => {
  await open(page, 'group=assistants');
  const prices = page.getByRole('table', { name: 'Prices (USD per million tokens)' });
  const phone = await page.evaluate(() => innerWidth < 600 + 120);
  const display = await prices.locator('tbody td').first().evaluate(node => getComputedStyle(node).display);
  expect(display).toBe(phone ? 'flex' : 'table-cell');
  if (phone) {
    const cell = prices.locator('tbody tr').first().locator('td').first();
    const gap = await cell.evaluate(td => td.getBoundingClientRect().right - td.querySelector('.orchard-table-value')!.getBoundingClientRect().right);
    expect(gap).toBeLessThanOrEqual(17);
    await expect(cell).toHaveAccessibleName('claude-haiku-4-5');
  } else {
    await expect(prices.getByRole('columnheader')).toHaveText(['Model id', 'Input', 'Cache write', 'Cache read', 'Output', 'Actions']);
  }
});

test('the process-display control shows full labels at 768 px', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 900 });
  await open(page, 'group=assistants');
  const labels = await page.getByRole('group', { name: 'Default process display' }).getByRole('button').evaluateAll(items => items.map(item => ({ text: item.textContent, cut: item.scrollWidth > item.clientWidth + 1 })));
  expect(labels.map(item => item.text)).toEqual(['Concise', 'Process', 'Full']);
  expect(labels.filter(item => item.cut)).toEqual([]);
});

test('a computer\'s page on a phone has one back control: its own, to the list of computers', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, 'group=computers&host=mac');
  await expect(page.locator('.lab-host-page')).toBeVisible();
  await expect(page.locator('.lab-host-back')).toBeVisible();
  await expect(page.locator('.lab-settings-head > button:visible')).toHaveCount(0);
});

test('counts one run as "1 run" in English', async ({ page }) => {
  await open(page, 'group=assistants');
  const today = page.getByRole('table', { name: 'Today' });
  await expect(today.locator('.orchard-table-value').filter({ hasText: /run/ })).toHaveText(/^1 run$/);
  await expect(page.getByRole('table', { name: 'This month' }).locator('.orchard-table-value').filter({ hasText: /run/ }).first()).toHaveText(/^44 runs$/);
});

test.describe('in Chinese', () => {
  test.use({ locale: 'zh-CN' });
  test('counts one run as "1 次运行" and keeps the Settings words in Chinese', async ({ page }) => {
    await open(page, 'group=assistants');
    await expect(page.getByRole('table', { name: '今天' }).locator('.orchard-table-value').filter({ hasText: '运行' })).toHaveText(/^1 次运行$/);
    await expect(page.getByRole('region', { name: '无人值守工作' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
});

test('the groups list of the phone and the Me screen keep to one column', async ({ page }) => {
  await open(page, 'x=1');
  const phone = await page.evaluate(() => innerWidth <= 760);
  if (!phone) { await expect(page.locator('.lab-settings-sidebar')).toBeVisible(); return; }
  await expect(page.locator('.lab-settings-me h1')).toHaveText('Me');
  const lefts = await page.locator('.lab-settings-group').evaluateAll(items => items.map(item => Math.round(item.getBoundingClientRect().left)));
  expect(new Set(lefts).size).toBe(1);
});
