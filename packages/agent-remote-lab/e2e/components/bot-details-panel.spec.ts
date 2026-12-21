// Component projects: webkit-desktop, webkit-mobile
import { expect, test, type Locator, type Page } from '@playwright/test';

// A standing bot's details panel (polish phase 2) on its fixture page: a sticky header over three tabs (Now, Routines, Setup), sections of
// one container style, two-line rows whose names are never cut for their metadata, a switch row that never stacks or clips, buttons that
// never break a word, and forms that save with their own bar. The panel is a column of 280, 360 or 440 px on a desktop and a sheet on a phone.
const PANEL_WIDTHS = [280, 360, 440] as const;
const url = (page: Page, mobile: boolean, query = '') => `/e2e/fixtures/bot-details.html?${mobile ? 'surface=sheet&' : ''}${query}`;
const scope = (page: Page, mobile: boolean) => mobile ? page.locator('dialog.orchard-sheet[open]') : page.locator('aside.lab-assistant-details');
const tab = (root: Locator, name: string) => root.locator('.lab-details-tabs').getByRole('button', { name, exact: true });
const changes = (page: Page) => page.evaluate(() => (window as unknown as { detailsChanges: unknown[] }).detailsChanges);

/** Whether nothing in the root pokes out of it sideways, and the page itself does not scroll sideways. */
const fits = (page: Page, root: Locator) => root.evaluate(node => {
  const box = node.getBoundingClientRect();
  return document.documentElement.scrollWidth <= innerWidth + 1
    && [...node.querySelectorAll('.lab-setting-card, .ui-list-row, .orchard-button, .orchard-toggle-track, .orchard-field')].every(part => {
      const rect = part.getBoundingClientRect();
      return rect.width === 0 || (rect.left >= box.left - 1 && rect.right <= box.right + 1);
    });
});
/** The buttons whose label breaks across lines or is cut: a button reads on one line at every width. */
const brokenButtons = (root: Locator) => root.locator('.orchard-button:visible').evaluateAll(nodes => nodes.flatMap(node => {
  // Only the text counts: an icon beside the label sits at its own height.
  const tops = new Set<number>();
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    const range = document.createRange();
    range.selectNodeContents(text);
    for (const rect of range.getClientRects()) tops.add(Math.round(rect.top));
  }
  const lines = tops.size;
  return lines > 1 || node.scrollWidth > node.clientWidth + 1 ? [`${node.textContent} (${lines} lines)`] : [];
}));

for (const width of PANEL_WIDTHS) {
  test(`the panel at ${width} px has no clipped switch, no broken button and nothing poking out, on every tab`, async ({ page, isMobile }) => {
    test.skip(!!isMobile, 'The column widths are a desktop panel; the phone has its own case below.');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(url(page, false, `width=${width}`));
    const panel = scope(page, false);
    await expect(panel.locator('.lab-details-tabs')).toBeVisible();
    for (const name of ['Now', 'Routines', 'Setup']) {
      await tab(panel, name).click();
      await expect(tab(panel, name)).toHaveAttribute('aria-pressed', 'true');
      expect(await brokenButtons(panel), `${name} tab`).toEqual([]);
      expect(await fits(page, panel), `${name} tab`).toBe(true);
    }
    // The pause switch: one switch, beside its name and whole inside its card.
    await tab(panel, 'Routines').click();
    const row = panel.locator('.lab-setting-row', { hasText: "Pause this bot's unattended work" });
    const [rowBox, textBox, switchBox, cardBox] = await Promise.all([row.boundingBox(), row.locator('.lab-setting-text').boundingBox(), row.getByRole('switch').boundingBox(), row.locator('xpath=ancestor::*[contains(@class,"lab-setting-card")]').boundingBox()]);
    expect(switchBox!.width).toBeGreaterThanOrEqual(30);
    expect(switchBox!.x).toBeGreaterThanOrEqual(textBox!.x + textBox!.width - 1);
    expect(switchBox!.x + switchBox!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 1);
    expect(Math.abs((switchBox!.y + switchBox!.height / 2) - (rowBox!.y + rowBox!.height / 2))).toBeLessThan(rowBox!.height / 2);
    // The name is the row's text once: the switch carries it for assistive technology and shows no second label.
    const shown = await panel.getByText("Pause this bot's unattended work", { exact: true }).evaluateAll(nodes => nodes.filter(node => node.getBoundingClientRect().width > 4).length);
    expect(shown).toBe(1);
    await expect(row.getByRole('switch')).toHaveAccessibleName("Pause this bot's unattended work");
    await row.getByRole('switch').click();
    expect(await changes(page)).toContainEqual({ pauseBot: true });
  });
}

test('the phone sheet fits on every tab, with whole switches and one-line buttons', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'A phone case.');
  await page.goto(url(page, true));
  const sheet = scope(page, true);
  await expect(sheet.locator('.lab-details-tabs')).toBeVisible();
  for (const name of ['Now', 'Routines', 'Setup']) {
    await tab(sheet, name).click();
    expect(await brokenButtons(sheet), `${name} tab`).toEqual([]);
    expect(await fits(page, sheet), `${name} tab`).toBe(true);
  }
  await tab(sheet, 'Routines').click();
  const row = sheet.locator('.lab-setting-row', { hasText: "Pause this bot's unattended work" });
  const [text, control] = await Promise.all([row.locator('.lab-setting-text').boundingBox(), row.getByRole('switch').boundingBox()]);
  expect(control!.x).toBeGreaterThanOrEqual(text!.x + text!.width - 1);
  expect(control!.x + control!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
});

test('three tabs under a header that stays while the sections scroll, with its hairline once scrolled', async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? page.viewportSize()! : { width: 1440, height: 700 });
  await page.goto(url(page, !!isMobile));
  const root = scope(page, !!isMobile);
  await expect(root.locator('.lab-details-tabs button')).toHaveText(['Now', 'Routines', 'Setup']);
  const top = root.locator('.lab-details-top');
  await expect(top).not.toHaveAttribute('data-scrolled', /.*/);
  // The details scroll in the panel or in the sheet's body; its header stays in view with the tabs under the avatar and name.
  await root.locator('.lab-details-panel').evaluate(node => {
    let scroller: HTMLElement | null = node.parentElement;
    while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    scroller!.scrollTop = 400;
  });
  await expect(top).toHaveAttribute('data-scrolled', 'true');
  const [headBox, tabsBox, viewport] = await Promise.all([top.boundingBox(), top.locator('.lab-details-tabs').boundingBox(), root.boundingBox()]);
  expect(tabsBox!.y).toBeGreaterThanOrEqual(viewport!.y);
  expect(headBox!.y).toBeLessThan(viewport!.y + 120);
  await expect(top.locator('.lab-assistant-card-name')).toBeVisible();
  // Every section is a titled card: no section without a heading, and no bare text button (every button is the kit's).
  for (const name of ['Now', 'Routines', 'Setup']) {
    await tab(root, name).click();
    const sections = root.locator('.lab-details-panel > section');
    for (const section of await sections.all()) await expect(section.locator('h3').first()).toBeVisible();
    // The routines list is phase 5's own and the session settings come from the shared client: the rest is the kit's.
    const bare = await root.locator('.lab-details-panel button').evaluateAll(nodes => nodes.filter(node => !node.closest('.lab-assistant-settings, .lab-routines')
      && !node.matches('.orchard-button, .ui-icon-button, .ui-list-row, .orchard-toggle, .orchard-segmented button, .orchard-disclosure-button')).map(node => node.textContent || node.getAttribute('aria-label')));
    expect(bare, `${name} tab`).toEqual([]);
  }
});

test('a sub-session keeps its whole name on one line and its state and time on the next, with no protocol bracket', async ({ page, isMobile }) => {
  for (const width of isMobile ? [0] : PANEL_WIDTHS) {
    await page.goto(url(page, !!isMobile, width ? `width=${width}` : ''));
    const root = scope(page, !!isMobile);
    const rows = root.locator('.lab-assistant-tasks .lab-detail-row-main');
    await expect(rows.first()).toBeVisible();
    // Sub-sessions that ended long ago wait behind Earlier; their rows follow the same rule once it is open.
    for (const earlier of await root.locator('.lab-assistant-tasks .orchard-disclosure-button[aria-expanded="false"]').all()) await earlier.click();
    const lines = await rows.evaluateAll(nodes => nodes.map(node => {
      const title = node.querySelector<HTMLElement>('.ui-list-row-title')!, subtitle = node.querySelector<HTMLElement>('.ui-list-row-subtitle');
      return { title: title.textContent, cut: title.scrollWidth > title.clientWidth + 1, below: !subtitle || subtitle.getBoundingClientRect().top >= title.getBoundingClientRect().bottom - 1,
        subtitleShown: !subtitle || subtitle.scrollWidth <= subtitle.clientWidth + 1 };
    }));
    // Names that fit the column are never cut for the metadata; the framed title reads as an untitled session.
    for (const line of lines.filter(item => ['csv-totals', 'csv-form', 'Untitled session', 'Release notes writer'].includes(item.title!))) expect(line, `${width}`).toMatchObject({ cut: false, below: true, subtitleShown: true });
    expect(lines.map(line => line.title).join('|')).not.toContain('[');
    expect(lines.map(line => line.title)).toContain('Untitled session');
  }
});

test('the Setup tab saves the mission and the chief with an inline bar that wakes on a change', async ({ page, isMobile }) => {
  await page.goto(url(page, !!isMobile));
  const root = scope(page, !!isMobile);
  await tab(root, 'Setup').click();
  const mission = root.locator('section', { has: page.getByRole('heading', { name: 'Mission', exact: true }) });
  const field = mission.getByLabel('Mission');
  const save = mission.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeDisabled();
  await expect(mission.getByRole('button', { name: 'Discard' })).toHaveCount(0);
  expect(await field.evaluate(node => getComputedStyle(node).resize)).toBe('none');
  await field.fill('Keep the release on track.');
  await expect(save).toBeEnabled();
  await expect(mission.getByRole('button', { name: 'Discard' })).toBeVisible();
  await save.click();
  await expect(mission.getByText('Saved')).toBeVisible();
  expect(await changes(page)).toContainEqual({ mission: 'Keep the release on track.' });
  await expect(save).toBeDisabled();
  const chief = root.locator('section', { has: page.getByRole('heading', { name: 'Chief', exact: true }) });
  await expect(chief.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await chief.getByLabel('Chief').selectOption({ label: 'Release tracker' });
  await chief.getByRole('button', { name: 'Save', exact: true }).click();
  expect(await changes(page)).toContainEqual({ chief: expect.stringMatching(/^b_2/) });
  // The primary mark is one switch row, off for this bot until chosen.
  const primary = root.getByRole('switch', { name: 'Primary assistant' });
  await expect(primary).toHaveAttribute('aria-checked', 'false');
  await primary.click();
  await expect(primary).toHaveAttribute('aria-checked', 'true');
  expect(await changes(page)).toContainEqual({ primary: true });
});

test('memory lists facts as rows with icon buttons and adds one from its input row', async ({ page, isMobile }) => {
  await page.goto(url(page, !!isMobile));
  const root = scope(page, !!isMobile);
  await tab(root, 'Setup').click();
  const facts = root.locator('.lab-memory-fact');
  await expect(facts).toHaveCount(3);
  await expect(facts.first().getByRole('button', { name: 'Edit fact' })).toBeVisible();
  await root.getByLabel('A fact it should keep').fill('Standup is at 9:30.');
  await root.getByRole('button', { name: 'Add fact' }).click();
  await expect(facts).toHaveCount(4);
  await facts.nth(0).getByRole('button', { name: 'Delete fact' }).click();
  await expect(facts).toHaveCount(3);
  // The staff reads as rows with an avatar and the name.
  await expect(root.getByRole('list', { name: 'Staff' }).getByRole('button')).toHaveCount(0);
  await expect(root.getByRole('list', { name: 'Staff' }).getByText('Release tracker')).toBeVisible();
});

test('the Setup tab keeps a one-line personality beside the mission, saved by its own bar and limited to 200 characters', async ({ page, isMobile }, testInfo) => {
  await page.goto(url(page, !!isMobile));
  const root = scope(page, !!isMobile);
  await tab(root, 'Setup').click();
  const mission = root.locator('section', { has: page.getByRole('heading', { name: 'Mission', exact: true }) });
  const field = mission.getByLabel('Personality');
  const save = mission.getByRole('button', { name: 'Save personality' });
  await expect(field).toHaveValue('A dry, precise reviewer.');
  await expect(mission).toContainText('One line that refines the account');
  await expect(save).toBeDisabled();
  expect(await field.evaluate(node => (node as HTMLInputElement).maxLength)).toBe(200);
  await field.fill('A warm, patient coach.');
  await expect(mission).toContainText('22 / 200');
  await expect(save).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await mission.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('personality.png') });
  await save.click();
  expect(await changes(page)).toContainEqual({ personality: 'A warm, patient coach.' });
  await field.fill('');
  await save.click();
  expect(await changes(page)).toContainEqual({ personality: '' });
});

test('the Setup tab shows how the bot works and who set each version of its mission, when and why, newest first', async ({ page, isMobile }, testInfo) => {
  await page.goto(url(page, !!isMobile));
  const root = scope(page, !!isMobile);
  await tab(root, 'Setup').click();
  const mission = root.locator('section', { has: page.getByRole('heading', { name: 'Mission', exact: true }) });
  await expect(mission).toContainText('How it works');
  await expect(mission).toContainText('Answer messages at once; run long work in sub-sessions and report the evidence.');
  const versions = mission.locator('.lab-mission-version');
  await expect(versions).toHaveCount(2);
  await expect(versions.first()).toContainText('Chief ·');
  await expect(versions.first()).toContainText('It ran every tier itself; it plans and delegates now.');
  await expect(versions.nth(1)).toContainText('Tracker ·');
  await expect(versions.first().getByText('Keep the 2.0 release on track and tell me when something blocks it.')).toBeHidden();
  await versions.first().getByText('Show the text').click();
  await expect(versions.first().getByText('Keep the 2.0 release on track and tell me when something blocks it.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await versions.first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('mission-versions.png') });
});

test('the Routines tab keeps the bot\'s self-review: a switch, the model, the last run and a journal whose entries the person undoes', async ({ page, isMobile }, testInfo) => {
  await page.goto(url(page, !!isMobile));
  const root = scope(page, !!isMobile);
  await tab(root, 'Routines').click();
  const card = root.locator('section', { has: page.getByRole('heading', { name: 'Self-review', exact: true }) });
  await expect(card).toContainText('reviews its recent conversations in the background');
  const on = card.getByRole('switch', { name: 'Self-review' });
  await expect(on).toHaveAttribute('aria-checked', 'true');
  await expect(card.getByLabel('Model for background work')).toHaveValue('');
  await expect(card.locator('option', { hasText: 'Use the account setting (claude-haiku-4-5)' })).toHaveCount(1);
  await expect(card.getByText(/·\s*≈ \$0\.031\s*·\s*Saved 2, rejected 1\s*·\s*claude-haiku-4-5 \(cheapest priced\)/)).toBeVisible();
  await expect(card).toContainText('≈');
  // The review routine is the card's, not a row of the routine list.
  await expect(root.locator('li[data-routine="review"]')).toHaveCount(0);
  await on.click();
  await expect(on).toHaveAttribute('aria-checked', 'false');
  await card.getByLabel('Model for background work').selectOption('claude-sonnet-4-5');
  await card.getByRole('button', { name: 'Recent changes' }).click();
  const entries = card.locator('.lab-review-entry');
  await expect(entries).toHaveCount(3);
  await expect(entries.first()).toContainText('Skill');
  const historical = entries.filter({ hasText: 'was: Prefers long answers.' });
  await expect(historical.getByText('Older entry · Verify scope before sharing', { exact: true })).toBeVisible();
  await expect(historical.getByRole('button', { includeHidden: true })).toHaveCount(0);
  await expect(entries.first()).toContainText('+ Skill: release-checklist v1');
  await expect(entries.first()).toContainText('Run ');
  await expect(card.getByText('Saved 2, rejected 1')).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('review.png') });
  await entries.nth(2).getByRole('button', { name: 'Undo' }).click();
  await expect(entries.nth(2)).toContainText('Undone');
  const skill = entries.first();
  await skill.getByRole('button', { name: 'Undo' }).click();
  await expect(card).toContainText('Changed since; nothing undone.');
  await expect(skill.getByRole('button', { name: 'Undo' })).toBeEnabled();
  // Only the memory and skill requested Undo. The historical account entry at index 1 stays read-only.
  expect(await changes(page)).toEqual([{ reviewPaused: true }, { reviewModel: 'claude-sonnet-4-5' }, { reviewUndo: 0 }, { reviewUndo: 2 }]);
});

test('the Setup tab marks a fact a review wrote in the memory list', async ({ page, isMobile }) => {
  await page.goto(url(page, !!isMobile));
  const root = scope(page, !!isMobile);
  await tab(root, 'Setup').click();
  const fact = root.locator('.lab-memory-fact', { hasText: 'The repo uses pnpm workspaces.' });
  await expect(fact.locator('[data-via="review"]')).toHaveText(/On review/);
  await expect(root.locator('.lab-memory-fact', { hasText: 'Prefers short status updates' }).locator('[data-via="review"]')).toHaveCount(0);
});

test.describe('in Chinese', () => {
  test.use({ locale: 'zh-CN' });
  test('the self-review card and the personality row read in Chinese without clipping', async ({ page, isMobile }, testInfo) => {
    await page.goto(url(page, !!isMobile));
    const root = scope(page, !!isMobile);
    await tab(root, '例行任务').click();
    const card = root.locator('section', { has: page.getByRole('heading', { name: '自我复盘', exact: true }) });
    await expect(card).toContainText('后台回顾最近的对话');
    await expect(card.getByRole('switch', { name: '自我复盘' })).toBeVisible();
    await card.getByRole('button', { name: '最近的变更' }).click();
    await expect(card.getByText('历史条目 · 共享前请核实范围', { exact: true })).toBeVisible();
    await expect(card.getByRole('button', { name: '撤销' }).first()).toBeVisible();
    await expect(card.getByText('保存 2 条，拒绝 1 条')).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('review-zh.png') });
    await tab(root, '设置').click();
    await expect(root.getByLabel('个性')).toHaveValue('A dry, precise reviewer.');
    await expect(root.getByRole('button', { name: '保存个性' })).toBeDisabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
});
