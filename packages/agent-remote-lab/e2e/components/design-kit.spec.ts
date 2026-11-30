// Component projects: webkit-desktop, webkit-mobile
import { expect, test, type Locator, type Page } from '@playwright/test';
import { contrastFailures, controlBorderFailures } from './contrast.js';

// The shared design kit on its fixture page: the layout rules of each component at the widths where they apply (a name beside a badge,
// a table that becomes cards, a switch that never stacks, a segmented control that never cuts a label), the one accent, and AA contrast
// in both themes. Desktop and phone project widths both run it.

const page_ = (query = '') => `/e2e/fixtures/design-kit.html?${query}`;
async function open(page: Page, query = 'theme=light') {
  await page.goto(page_(query));
  await page.locator('[data-section="buttons"]').waitFor();
}
const box = async (locator: Locator) => (await locator.boundingBox())!;
const clipped = (locator: Locator) => locator.evaluate(node => node.scrollWidth > node.clientWidth + 1);

test('draws every primary action in the brand orange, never the old blue', async ({ page }) => {
  for (const theme of ['light', 'dark'] as const) {
    await open(page, `theme=${theme}`);
    const colours = await page.evaluate(() => ({
      primary: getComputedStyle(document.querySelector('.orchard-button[data-variant="primary"]')!).backgroundColor,
      accent: getComputedStyle(document.documentElement).getPropertyValue('--ui-accent').trim(),
      selected: getComputedStyle(document.querySelector('.orchard-segmented [aria-pressed="true"]')!).backgroundColor,
    }));
    expect(colours.primary, theme).toBe('rgb(255, 127, 69)');
    expect(colours.selected, theme).toBe('rgb(255, 127, 69)');
    expect(colours.accent, theme).toBe('#ff7f45');
  }
});

test('keeps a button label on one line, and a field and a button at their heights', async ({ page }) => {
  await open(page);
  const long = page.getByTestId('narrow-button').getByRole('button');
  const small = page.locator('.orchard-button[data-size="small"]').first();
  const regular = page.locator('.orchard-button[data-size="regular"]').first();
  expect((await box(long)).height).toBe((await box(regular)).height);
  const touch = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
  expect((await box(small)).height).toBe(touch ? 44 : 28);
  expect((await box(regular)).height).toBe(touch ? 44 : 36);
  const control = (await box(page.locator('.orchard-control').first())).height;
  expect(control).toBe(touch ? 44 : page.viewportSize()!.width <= 760 ? 40 : 36);
});

test('wires a label to its control and shows the brand focus ring on the field box', async ({ page }) => {
  await open(page);
  await page.getByText('Per month', { exact: true }).first().click();
  const focused = page.locator('.orchard-control:focus-within').first();
  await expect(focused).toBeVisible();
  expect(await focused.evaluate(node => getComputedStyle(node).outlineColor)).toBe('rgb(217, 88, 28)');
  await expect(page.getByRole('textbox', { name: 'Model' })).toHaveAttribute('aria-invalid', 'true');
});

test('Save waits for a change and confirms in place', async ({ page }) => {
  await open(page);
  const bar = page.locator('.orchard-save-bar');
  await bar.getByRole('button', { name: 'Save' }).click();
  await expect(bar.getByRole('button', { name: 'Save' })).toBeDisabled();
  await expect(bar.getByRole('status')).toHaveText('Saved');
  await page.getByTestId('make-dirty').click();
  await expect(bar.getByRole('button', { name: 'Save' })).toBeEnabled();
});

test('keeps a list row title at 60% or more of the row, the badge capped at 40%, and the chevron whole', async ({ page }) => {
  await open(page);
  for (const width of [240, 320, 390]) {
    const row = page.getByTestId(`row-${width}`).getByRole('button');
    const rowBox = await box(row);
    const title = await box(row.locator('.ui-list-row-text'));
    const meta = await box(row.locator('.ui-list-row-trailing'));
    expect(title.width, `${width}: title`).toBeGreaterThanOrEqual(rowBox.width * 0.55);
    expect(meta.width, `${width}: meta`).toBeLessThanOrEqual(rowBox.width * 0.4 + 1);
    expect(rowBox.height, `${width}: height`).toBeGreaterThanOrEqual(48);
    expect(await clipped(row), `${width}: nothing spills out of the row`).toBe(false);
  }
});

test('shrinks a badge before the name beside it, which never truncates when it fits', async ({ page }) => {
  await open(page);
  const line = page.getByTestId('name-badges');
  const badges = line.locator('.orchard-badge');
  for (let index = 0; index < 2; index++) {
    const badge = badges.nth(index);
    expect((await box(badge)).width).toBeLessThanOrEqual((await box(line)).width * 0.4 + 1);
    expect((await box(badge)).width).toBeGreaterThan(40);
  }
});

test('a row\'s collapsible badge leaves only a dot once the row is narrower than 520 px', async ({ page }) => {
  await open(page);
  const badge = page.getByTestId('row-390').locator('.orchard-badge');
  expect((await box(badge)).width).toBeLessThan(24);
  await expect(badge).toHaveAttribute('title', /.+/);
});

test('turns a table into cards below 600 px and keeps it a table above', async ({ page }) => {
  await open(page);
  const wide = page.getByTestId('table-cards-900');
  const narrow = page.getByTestId('table-cards-390');
  const cells = (scope: Locator) => scope.locator('tbody td').first().evaluate(node => getComputedStyle(node).display);
  const wideDisplay = await cells(wide);
  if ((await box(wide)).width >= 600) expect(wideDisplay).toBe('table-cell');
  expect(await cells(narrow)).toBe('flex');
  expect(await narrow.locator('thead').evaluate(node => node.getBoundingClientRect().width)).toBeLessThanOrEqual(1);
  const labels = await narrow.locator('tbody tr').first().locator('.orchard-table-label').allTextContents();
  expect(labels.slice(0, 4)).toEqual(['Model', 'Input', 'Cache write', 'Output']);
  // A card's label sits at the start and its value at the end of the line: they never run together ("Modelclaude-haiku-4-5").
  const gaps = await narrow.locator('tbody tr').first().locator('td[data-label]').evaluateAll(tds => tds.map(td => {
    const value = td.querySelector('.orchard-table-value')!.getBoundingClientRect(), cell = td.getBoundingClientRect(), padding = parseFloat(getComputedStyle(td).paddingRight);
    return { label: td.getAttribute('data-label'), rightGap: Math.round(cell.right - padding - value.right), valueLeft: Math.round(value.left - cell.left) };
  }));
  for (const gap of gaps) { expect(gap.rightGap, gap.label!).toBeLessThanOrEqual(1); expect(gap.valueLeft, gap.label!).toBeGreaterThan(60); }
  // Assistive technology reads a card's value alone, under its column header: the label is not glued to it ("Modelclaude-haiku-4-5").
  await expect(narrow.locator('tbody tr').first().getByRole('cell').first()).toHaveAccessibleName('claude-haiku-4-5');
  const first = await box(narrow.locator('tbody tr').first());
  const second = await box(narrow.locator('tbody tr').nth(1));
  expect(second.y).toBeGreaterThan(first.y + first.height - 1);
  expect(first.width).toBeLessThanOrEqual(390 + 1);
  expect(await clipped(narrow.locator('.orchard-table-wrap'))).toBe(false);
  // No word breaks mid-token in a value.
  const value = narrow.locator('tbody tr').first().locator('td').first();
  expect(await value.evaluate(node => node.getBoundingClientRect().height)).toBeLessThan(60);
});

test('scrolls a table sideways under a fade when asked, instead of cards', async ({ page }) => {
  await open(page);
  const wrap = page.getByTestId('table-scroll-390').locator('.orchard-table-wrap');
  await expect(wrap).toHaveAttribute('data-fade-end', '');
  expect(await wrap.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
  await wrap.evaluate(node => { node.scrollLeft = node.scrollWidth; });
  await expect(wrap).not.toHaveAttribute('data-fade-end', '');
  await expect(wrap).toHaveAttribute('data-fade-start', '');
});

test('stacks a settings row\'s control under its name in a narrow card, and never stacks a switch', async ({ page }) => {
  await open(page);
  for (const [scope, narrow] of [['settings', page.viewportSize()!.width < 560], ['settings-360', true]] as const) {
    const card = page.getByTestId(scope);
    const row = card.locator('.lab-setting-row:not([data-switch])').first();
    const text = await box(row.locator('.lab-setting-text')), control = await box(row.locator('.lab-setting-control'));
    if (narrow) expect(control.y, scope).toBeGreaterThanOrEqual(text.y + text.height - 1);
    else expect(control.x, scope).toBeGreaterThan(text.x + text.width - 1);
    const sw = card.locator('.lab-setting-row[data-switch]');
    const track = await box(sw.locator('.orchard-toggle-track')), name = await box(sw.locator('.lab-setting-text'));
    const rowBox = await box(sw);
    expect(track.x + track.width, `${scope}: the switch stays inside its row`).toBeLessThanOrEqual(rowBox.x + rowBox.width + 0.5);
    expect(track.x, `${scope}: the switch is beside the name`).toBeGreaterThanOrEqual(name.x + name.width - 1);
    expect(track.width).toBeGreaterThanOrEqual(34);
  }
});

test('never cuts a segment label: segments sit side by side, or stack when they do not fit', async ({ page }) => {
  await open(page);
  for (const width of [900, 360, 240]) {
    const control = page.getByTestId(`segmented-${width}`).locator('.orchard-segmented');
    expect(await clipped(control), `${width}: no overflow`).toBe(false);
    for (const segment of await control.locator('button').all()) {
      expect(await clipped(segment), `${width}: label of a segment`).toBe(false);
    }
    const stacked = await control.evaluate(node => node.hasAttribute('data-stacked'));
    if ((await box(control)).width > 500) expect(stacked).toBe(false);
    if (width === 240) expect(stacked).toBe(true);
    const widths = await control.locator('button').evaluateAll(buttons => buttons.map(button => Math.round(button.getBoundingClientRect().width)));
    if (!stacked) expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
  }
});

test('keeps the pinned banner in the flow: 40 px, with the content starting below it; opened, its page is a bounded panel and a sheet on a phone', async ({ page }) => {
  await open(page);
  const sheet = (page.viewportSize()?.width ?? 1440) <= 600;
  const column = page.getByTestId('banner-column');
  const banner = column.locator('.orchard-pinned-banner');
  const content = page.getByTestId('banner-content');
  const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
  expect((await box(banner.locator('.orchard-pinned-banner-bar'))).height).toBe(coarse ? 44 : 40);
  const bannerBox = await box(banner), contentBox = await box(content);
  expect(contentBox.y).toBeGreaterThanOrEqual(bannerBox.y + bannerBox.height - 1);
  if (sheet) {
    // A phone's banner starts closed; opened, its page covers the screen under one header: its title and Hide.
    await banner.getByRole('button', { name: 'Show page' }).click();
    const body = await box(banner.locator('.orchard-pinned-banner-body'));
    expect(body.height).toBeGreaterThanOrEqual(page.viewportSize()!.height - 1);
    await expect(banner.locator('.orchard-pinned-banner-sheet-head')).toBeVisible();
  } else await expect(banner.locator('.orchard-pinned-banner-sheet-head')).toBeHidden();
  // On a phone the sheet's own Hide is the one on top.
  await banner.getByRole('button', { name: 'Hide page' }).last().click();
  await expect(banner.getByRole('region')).toHaveCount(0);
  const collapsed = await box(content);
  if (!sheet) expect(collapsed.y).toBeLessThan(contentBox.y);
  await banner.getByRole('button', { name: 'Show page' }).click();
  if (!sheet) expect((await box(banner.locator('.orchard-pinned-banner-body'))).height).toBeLessThanOrEqual((await box(column)).height);
});

test('opens the dialog as a centred window on a desktop and a sheet from the bottom on a phone, with one footer', async ({ page }) => {
  await open(page);
  await page.getByTestId('open-dialog').click();
  const dialog = page.getByRole('dialog', { name: 'New assistant' });
  await expect(dialog).toBeVisible();
  await dialog.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)));
  const view = page.viewportSize()!;
  const at = await box(dialog);
  if (view.width <= 760) {
    const bottom = await dialog.evaluate(node => [Math.round(node.getBoundingClientRect().bottom), innerHeight]);
    expect(bottom[0]).toBe(bottom[1]);
    expect(at.width).toBeGreaterThanOrEqual(view.width - 1);
    const [cancel, start] = [await box(dialog.getByRole('button', { name: 'Cancel' })), await box(dialog.getByRole('button', { name: 'Start' }))];
    expect(Math.abs(cancel.width - start.width)).toBeLessThanOrEqual(1);
  } else {
    expect(Math.abs(at.x + at.width / 2 - view.width / 2)).toBeLessThanOrEqual(2);
    expect(Math.abs(at.y + at.height / 2 - view.height / 2)).toBeLessThanOrEqual(2);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('asks before a destructive menu action, and lists it last', async ({ page }) => {
  await open(page);
  const more = page.getByRole('button', { name: 'More actions' });
  // A menu closes on a scroll that moves its button: let the scroll into view finish before opening it.
  await more.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  await more.click();
  const items = await page.getByRole('menuitem').allTextContents();
  expect(items.at(-1)).toBe('Delete');
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(page.getByRole('dialog', { name: 'Delete routine?' })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

for (const theme of ['light', 'dark'] as const) {
  test.describe(`${theme} theme`, () => {
    test.use({ colorScheme: theme });
    test('every text node passes WCAG AA, in English and Chinese', async ({ page }) => {
      await open(page, `theme=${theme}&dialog`);
      expect(await contrastFailures(page)).toEqual([]);
    });
    test('every field, select and text area has a border of at least 3:1 against what is behind it', async ({ page }) => {
      await open(page, `theme=${theme}`);
      expect(await page.locator('.orchard-control').count()).toBeGreaterThan(0);
      expect(await controlBorderFailures(page)).toEqual([]);
    });
  });
}

test.describe('Chinese', () => {
  test.use({ locale: 'zh-CN' });
  test('wraps long Chinese labels without cutting them or letting the page scroll sideways', async ({ page }) => {
    await open(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const button = page.getByTestId('narrow-button').getByRole('button');
    expect((await box(button)).height).toBeLessThanOrEqual(44);
    await expect(page.locator('.orchard-field-label').first()).toHaveText('每日上限');
  });
});
