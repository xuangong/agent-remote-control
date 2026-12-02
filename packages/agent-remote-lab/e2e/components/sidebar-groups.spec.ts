// Component projects: webkit-desktop, orchard-phone-webkit
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { englishWords } from './english-words.js';

// Managing groups from the Chats sidebar, as an ordinary IM app does: a + menu, a menu and a fold on each group heading, dragging an
// assistant onto a group and a group between groups with the pointer, and on a phone an Edit mode whose handles drag. A chief moves
// with its team. The fixture keeps its groups in memory, applying each operation by the protocol's rules as the Relay does.

const phone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 430;
const url = (query = '') => `/e2e/fixtures/assistant-conversation.html?layout=bot&mode=bot&groups=1${query}`;
const group = (page: Page, title: string) => page.locator('.lab-chat-group').filter({ has: page.locator('.lab-chat-group-title', { hasText: new RegExp(`^\\s*${title}\\s*$`) }) });
const titles = async (page: Page) => (await page.locator('.lab-chat-group-title').allTextContents()).map(text => text.trim());
const names = (section: Locator) => section.locator('.lab-bot-name').allTextContents();
const row = (section: Locator, name: string) => section.locator('.lab-bot-row', { has: section.page().locator('.lab-bot-name', { hasText: new RegExp(`^${name}$`) }) });
const sheet = (page: Page) => page.locator('dialog.orchard-sheet[open]');
const shot = (page: Page, info: TestInfo, name: string) => page.screenshot({ path: `/tmp/sidebar-groups-shots/${info.project.name}-${name}.png` });

/** Opens a menu once its button has come into view (a menu closes when its button moves), then chooses an item. */
async function choose(button: Locator, item: string) {
  await button.scrollIntoViewIfNeeded();
  await expect(button).toBeInViewport();
  await button.click();
  await button.page().getByRole('menuitem', { name: item, exact: true }).click();
}
const groupAction = (page: Page, title: string, item: string) => choose(page.getByRole('button', { name: `Group actions: ${title}`, exact: true }), item);
const add = (page: Page, item: string) => choose(page.locator('.lab-sidebar-header').getByRole('button', { name: 'Add', exact: true }), item);

async function center(target: Locator) {
  const box = (await target.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
/** A mouse drag from `from` to `to`, calling `during` while the button is still down. */
async function drag(page: Page, from: Locator, to: Locator, during?: () => Promise<void>, where: 'middle' | 'top' | 'bottom' = 'middle') {
  await from.scrollIntoViewIfNeeded();
  const start = await center(from), box = (await to.boundingBox())!;
  const end = { x: box.x + box.width / 2, y: where === 'top' ? box.y + 4 : where === 'bottom' ? box.y + box.height - 4 : box.y + box.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 12, start.y + 12, { steps: 3 });
  await page.mouse.move(end.x, end.y, { steps: 10 });
  await during?.();
  await page.mouse.up();
}
/** A finger on a handle, as pointer events carry it: down on the handle, moves and up on the window. */
const finger = {
  down: (handle: Locator, point: { x: number; y: number }) => handle.evaluate((node, at) => node.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 7, pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true, clientX: at.x, clientY: at.y })), point),
  move: (page: Page, point: { x: number; y: number }) => page.evaluate(at => window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 7, pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true, clientX: at.x, clientY: at.y })), point),
  up: (page: Page, point: { x: number; y: number }) => page.evaluate(at => window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 7, pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true, clientX: at.x, clientY: at.y })), point),
};
async function fingerDrag(page: Page, handle: Locator, to: Locator, during?: () => Promise<void>) {
  const start = await center(handle), end = await center(to);
  await finger.down(handle, start);
  for (const share of [0.2, 0.5, 0.8, 1]) await finger.move(page, { x: start.x + (end.x - start.x) * share, y: start.y + (end.y - start.y) * share });
  await during?.();
  await finger.up(page, end);
}
/** Drags with the pointer a desktop has, or with a finger on the handle Edit shows on a phone. */
async function moveBot(page: Page, name: string, from: Locator, to: Locator, during?: () => Promise<void>) {
  if (!phone(page)) return drag(page, row(from, name), to.locator('.lab-chat-group-head'), during);
  return fingerDrag(page, page.getByRole('button', { name: `Drag to move ${name}`, exact: true }), to.locator('.lab-chat-group-head'), during);
}
async function startEdit(page: Page) { if (phone(page)) await page.locator('.lab-sidebar-header').getByRole('button', { name: 'Edit', exact: true }).click(); }

test('adds a group and an assistant from the + menu of the sidebar header', async ({ page }, info) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(url());
  expect(await titles(page)).toEqual(['Notes', 'Research', 'Ungrouped']);
  const button = page.locator('.lab-sidebar-header').getByRole('button', { name: 'Add', exact: true });
  await button.click();
  expect(await page.getByRole('menuitem').allTextContents()).toEqual(['New assistant', 'New group']);
  await shot(page, info, 'add-menu');
  await page.getByRole('menuitem', { name: 'New group', exact: true }).click();
  await sheet(page).getByRole('textbox', { name: 'Group name' }).fill('Ops');
  await sheet(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet(page)).toHaveCount(0);
  // The new group is in the sidebar while it is empty, a place to drop an assistant, before the default group.
  await expect.poll(() => titles(page)).toEqual(['Notes', 'Research', 'Ops', 'Ungrouped']);
  await expect(group(page, 'Ops').locator('.lab-chat-group-empty')).toBeVisible();
  await shot(page, info, 'new-group');
  expect(errors).toEqual([]);
});

test('renames a group, moves it up and down, and deletes one that has assistants after asking, which move to Ungrouped', async ({ page }, info) => {
  await page.goto(url());
  await groupAction(page, 'Research', 'Rename…');
  await sheet(page).getByRole('textbox', { name: 'Group name' }).fill('Research team');
  await sheet(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => titles(page)).toEqual(['Notes', 'Research team', 'Ungrouped']);
  await groupAction(page, 'Research team', 'Move up');
  await expect.poll(() => titles(page)).toEqual(['Research team', 'Notes', 'Ungrouped']);
  await groupAction(page, 'Research team', 'Move down');
  await expect.poll(() => titles(page)).toEqual(['Notes', 'Research team', 'Ungrouped']);
  // The last group people made cannot go below the default group.
  await page.getByRole('button', { name: 'Group actions: Research team', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Move down', exact: true })).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
  await groupAction(page, 'Research team', 'Delete group');
  await expect(sheet(page).getByRole('heading', { name: 'Delete “Research team”?' })).toBeVisible();
  await expect(sheet(page)).toContainText('The assistants in it move to “Ungrouped”.');
  await shot(page, info, 'delete-group');
  await sheet(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(await titles(page)).toEqual(['Notes', 'Research team', 'Ungrouped']);
  await groupAction(page, 'Research team', 'Delete group');
  await sheet(page).getByRole('button', { name: 'Delete group', exact: true }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect.poll(() => titles(page)).toEqual(['Notes', 'Ungrouped']);
  expect(await names(group(page, 'Ungrouped'))).toEqual(expect.arrayContaining(['Ink', 'Rice', 'Scout', 'Gauge']));
});

test('renames the default group on this device but never deletes it', async ({ page }) => {
  await page.goto(url());
  await page.getByRole('button', { name: 'Group actions: Ungrouped', exact: true }).click();
  expect(await page.getByRole('menuitem').allTextContents()).toEqual(['Rename…']);
  await page.getByRole('menuitem', { name: 'Rename…', exact: true }).click();
  await sheet(page).getByRole('textbox', { name: 'Group name' }).fill('Loose ends');
  await sheet(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => titles(page)).toEqual(['Notes', 'Research', 'Loose ends']);
  await page.reload();
  await expect.poll(() => titles(page)).toEqual(['Notes', 'Research', 'Loose ends']);
});

test('folds and opens a group, keeps that on this device, and counts the assistants of a folded group', async ({ page }, info) => {
  await page.goto(url());
  const research = group(page, 'Research'), toggle = research.locator('.lab-chat-group-toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(research.locator('.lab-bot-row').first()).toBeHidden();
  await expect(research.getByRole('img', { name: '2 in this group' })).toBeVisible();
  await shot(page, info, 'folded');
  await page.reload();
  await expect(group(page, 'Research').locator('.lab-chat-group-toggle')).toHaveAttribute('aria-expanded', 'false');
  expect(await names(group(page, 'Notes'))).toEqual(['Chief', 'Reviewer', 'Builder']);
  await group(page, 'Research').locator('.lab-chat-group-toggle').click();
  expect(await names(group(page, 'Research'))).toEqual(['Scout', 'Gauge']);
});

test('drags an assistant onto a group with the mouse, draws where it lands, and opens nothing', async ({ page }, info) => {
  test.skip(phone(page), 'A phone drags from the handle Edit shows.');
  await page.goto(url('&section=notes&bot=chief'));
  const notes = group(page, 'Notes'), ungrouped = group(page, 'Ungrouped');
  const before = page.url();
  await drag(page, row(ungrouped, 'Ink'), notes.locator('.lab-chat-group-head'), async () => {
    await expect(notes).toHaveAttribute('data-drop', 'into');
    await expect(page.locator('.lab-roster-ghost')).toContainText('Ink');
    await shot(page, info, 'drag-bot');
  });
  await expect.poll(() => names(group(page, 'Notes'))).toContain('Ink');
  expect(await names(group(page, 'Ungrouped'))).toEqual(['Rice']);
  await expect(page.locator('[data-drop]')).toHaveCount(0);
  await expect(page.locator('.lab-roster-ghost')).toHaveCount(0);
  expect(page.url()).toBe(before);
  // Dropped on its own group, nothing moves.
  await drag(page, row(group(page, 'Notes'), 'Ink'), group(page, 'Notes').locator('.lab-chat-group-head'), async () => { await expect(page.locator('[data-drop]')).toHaveCount(0); });
  expect(await names(group(page, 'Notes'))).toContain('Ink');
  // Escape drops the drag, as in any list.
  const rice = row(group(page, 'Ungrouped'), 'Rice');
  await rice.scrollIntoViewIfNeeded();
  const start = await center(rice), target = await center(group(page, 'Research').locator('.lab-chat-group-head'));
  await page.mouse.move(start.x, start.y); await page.mouse.down(); await page.mouse.move(target.x, target.y, { steps: 8 });
  await expect(group(page, 'Research')).toHaveAttribute('data-drop', 'into');
  await page.keyboard.press('Escape'); await page.mouse.up();
  expect(await names(group(page, 'Ungrouped'))).toEqual(['Rice']);
});

test('scrolls the list under a drag held near its top edge, so a far group can be reached', async ({ page }) => {
  test.skip(phone(page), 'A phone drags from the handle Edit shows.');
  await page.goto(url('&assistants=24'));
  const scroller = page.locator('.lab-bot-roster');
  await scroller.evaluate(node => { node.scrollTop = node.scrollHeight; });
  const ink = row(group(page, 'Ungrouped'), 'Ink');
  await ink.scrollIntoViewIfNeeded();
  const start = await center(ink), area = (await scroller.boundingBox())!;
  const before = await scroller.evaluate(node => node.scrollTop);
  await page.mouse.move(start.x, start.y); await page.mouse.down();
  await page.mouse.move(start.x, area.y + 20, { steps: 10 });
  await expect.poll(() => scroller.evaluate(node => node.scrollTop)).toBeLessThan(before - 40);
  await page.keyboard.press('Escape'); await page.mouse.up();
  await expect(page.locator('.lab-roster-ghost')).toHaveCount(0);
});

test('drags a group header between groups to reorder them, never below Ungrouped', async ({ page }, info) => {
  test.skip(phone(page), 'A phone drags from the handle Edit shows.');
  await page.goto(url());
  await drag(page, group(page, 'Research').locator('.lab-chat-group-toggle'), group(page, 'Notes'), async () => {
    await expect(group(page, 'Notes')).toHaveAttribute('data-drop', 'before');
    await shot(page, info, 'drag-group');
  }, 'top');
  await expect.poll(() => titles(page)).toEqual(['Research', 'Notes', 'Ungrouped']);
  await expect(page.locator('.lab-chat-group-toggle[aria-expanded]').first()).toHaveAttribute('aria-expanded', 'true');
  // Dropped over the default group, it lands after the last group people made.
  await drag(page, group(page, 'Research').locator('.lab-chat-group-toggle'), group(page, 'Ungrouped'), async () => {
    await expect(group(page, 'Notes')).toHaveAttribute('data-drop', 'after');
  }, 'bottom');
  await expect.poll(() => titles(page)).toEqual(['Notes', 'Research', 'Ungrouped']);
  // The default group has no handle to drag: a click on its heading only folds it.
  await group(page, 'Ungrouped').locator('.lab-chat-group-toggle').click();
  await expect(group(page, 'Ungrouped').locator('.lab-chat-group-toggle')).toHaveAttribute('aria-expanded', 'false');
  expect(await titles(page)).toEqual(['Notes', 'Research', 'Ungrouped']);
});

test('draws the drop without motion when the reader asks for less', async ({ page }) => {
  test.skip(phone(page), 'A phone drags from the handle Edit shows.');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(url());
  await drag(page, row(group(page, 'Ungrouped'), 'Ink'), group(page, 'Research').locator('.lab-chat-group-head'), async () => {
    await expect(group(page, 'Research')).toHaveAttribute('data-drop', 'into');
    // Reduced motion leaves a transition no longer than a hundredth of a millisecond: none the eye can see.
    const seconds = (node: Element) => Math.max(...getComputedStyle(node).transitionDuration.split(',').map(parseFloat));
    expect(await group(page, 'Research').evaluate(seconds)).toBeLessThan(0.001);
    expect(await page.locator('.lab-roster-ghost').evaluate(seconds)).toBeLessThan(0.001);
  });
  await expect.poll(() => names(group(page, 'Research'))).toContain('Ink');
});

test('a phone has Edit: handles show with no jump, a handle drags an assistant, and Done hides them', async ({ page }, info) => {
  test.skip(!phone(page), 'Edit is a phone\'s way to drag.');
  await page.goto(url('&assistants=24'));
  const scroller = page.locator('.lab-bot-roster');
  const rows = page.locator('.lab-bot-row');
  const place = async () => ({ scroll: await scroller.evaluate(node => node.scrollTop), tops: await rows.evaluateAll(nodes => nodes.slice(0, 6).map(node => Math.round(node.getBoundingClientRect().top))) });
  const before = await place();
  await page.locator('.lab-sidebar-header').getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Done', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Drag to move Chief', exact: true })).toBeVisible();
  // Entering Edit moves nothing: the handles take room the rows kept for them.
  expect(await place()).toEqual(before);
  await shot(page, info, 'edit-mode');
  // The header scrolls with the list, so the list is at its top to tap Edit; from here it scrolls and keeps its place. Research's
  // heading and Ink, two groups down, are in the middle of the screen, away from the edges that scroll the list under a drag.
  const target = group(page, 'Research').locator('.lab-chat-group-head');
  await scroller.evaluate((node, y) => { node.scrollTop += y - 300; }, (await target.boundingBox())!.y);
  // A tap on a row opens nothing while editing.
  await row(group(page, 'Ungrouped'), 'Ink').click({ position: { x: 60, y: 20 } });
  await expect(page.locator('.lab-bot-conversation')).toBeHidden();
  const scrolled = await scroller.evaluate(node => node.scrollTop), headTop = (await target.boundingBox())!.y;
  const handle = page.getByRole('button', { name: 'Drag to move Ink', exact: true });
  await fingerDrag(page, handle, target, async () => { await expect(group(page, 'Research')).toHaveAttribute('data-drop', 'into'); await shot(page, info, 'edit-drag'); });
  await expect.poll(() => names(group(page, 'Research'))).toContain('Ink');
  // A finger on the handle moved an assistant: the list stayed where it was, and so did the heading it was dropped on.
  expect(Math.abs(await scroller.evaluate(node => node.scrollTop) - scrolled)).toBeLessThanOrEqual(1);
  expect(Math.abs((await target.boundingBox())!.y - headTop)).toBeLessThanOrEqual(1);
  await scroller.evaluate(node => { node.scrollTop = 0; });
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Drag to move/ })).toHaveCount(0);
  expect((await place()).tops[0]).toBe(before.tops[0]);
});

test('a phone reorders groups with the handle of a group heading', async ({ page }, info) => {
  test.skip(!phone(page), 'Edit is a phone\'s way to drag.');
  await page.goto(url());
  await page.locator('.lab-sidebar-header').getByRole('button', { name: 'Edit', exact: true }).click();
  const handle = page.getByRole('button', { name: 'Drag to reorder Research', exact: true });
  const notes = (await group(page, 'Notes').boundingBox())!;
  const start = await center(handle), end = { x: start.x, y: notes.y + 4 };
  await finger.down(handle, start);
  for (const share of [0.3, 0.6, 1]) await finger.move(page, { x: start.x, y: start.y + (end.y - start.y) * share });
  await expect(group(page, 'Notes')).toHaveAttribute('data-drop', 'before');
  await shot(page, info, 'edit-drag-group');
  await finger.up(page, end);
  await expect.poll(() => titles(page)).toEqual(['Research', 'Notes', 'Ungrouped']);
  // The default group has no handle.
  await expect(page.getByRole('button', { name: /Drag to reorder Ungrouped/ })).toHaveCount(0);
});

test('a phone keeps its edge swipe back to the list after Edit', async ({ page }) => {
  test.skip(!phone(page), 'An edge swipe is a phone\'s.');
  await page.goto(url());
  const edit = page.locator('.lab-sidebar-header').getByRole('button', { name: 'Edit', exact: true });
  await edit.click();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: 'Chief', exact: true }).click();
  await expect(page.locator('.lab-bot-conversation')).toBeVisible();
  await page.locator('.lab-bot-edge').evaluate(node => {
    const event = (type: string, x: number, y: number) => new PointerEvent(type, { pointerId: 9, pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true, clientX: x, clientY: y });
    node.dispatchEvent(event('pointerdown', 8, 400));
    for (const share of [0.25, 0.5, 0.75, 1]) window.dispatchEvent(event('pointermove', 8 + 252 * share, 400 + 10 * share));
    window.dispatchEvent(event('pointerup', 260, 410));
  });
  await expect(page.locator('.lab-bot-roster')).toBeVisible();
});

test.describe('a team', () => {
  const sheetItem = (page: Page, name: string) => sheet(page).getByRole('button', { name, exact: true });
  test('moves as one: dragging a staff bot moves its chief and the bots under it, and the drag says so', async ({ page }, info) => {
    test.skip(phone(page), 'The phone asks through Move to…, below.');
    await page.goto(url('&team=1'));
    expect(await names(group(page, 'Research'))).toEqual(['Scout', 'Gauge', 'Probe']);
    await drag(page, row(group(page, 'Research'), 'Probe'), group(page, 'Notes').locator('.lab-chat-group-head'), async () => {
      await expect(page.locator('.lab-roster-ghost')).toContainText('moves Scout’s team (3)');
      await shot(page, info, 'drag-team');
    });
    await expect.poll(() => names(group(page, 'Notes'))).toEqual(expect.arrayContaining(['Scout', 'Gauge', 'Probe']));
    await expect(page.getByRole('status').filter({ hasText: 'Scout’s team (3) is in “Notes” now.' })).toBeVisible();
    // Research stays, empty: only a group of one assistant leaves with it.
    expect(await titles(page)).toEqual(['Notes', 'Research', 'Ungrouped']);
    await expect(group(page, 'Research').locator('.lab-chat-group-empty')).toBeVisible();
  });

  test('says the same in Move to…, and New group… creates the group and moves the team in one step', async ({ page }, info) => {
    await page.goto(url('&team=1'));
    // A right-click, or a long press on a phone, opens the chat's menu.
    await row(group(page, 'Research'), 'Gauge').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Move to group…', exact: true }).click();
    await expect(sheet(page).locator('[data-team-note]')).toHaveText('Moves Scout’s team (3).');
    await shot(page, info, 'move-to-team');
    await expect(sheet(page).getByRole('button', { name: 'New group…', exact: true })).toBeVisible();
    await sheet(page).getByRole('button', { name: 'New group…', exact: true }).click();
    await sheet(page).getByRole('textbox', { name: 'Group name' }).fill('Launch');
    await sheet(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect.poll(() => titles(page)).toContain('Launch');
    expect(await names(group(page, 'Launch'))).toEqual(['Scout', 'Gauge', 'Probe']);
    expect(await names(group(page, 'Research'))).toEqual([]);
  });

  test.describe('in Chinese', () => {
    test.use({ locale: 'zh-CN' });
    test('says what a drag carries in Chinese: the whole team of the staff bot, named by its chief', async ({ page }, info) => {
      test.skip(phone(page), 'The phone asks through Move to….');
      await page.goto(url('&team=1'));
      await drag(page, row(group(page, '研究'), '探针'), group(page, '笔记').locator('.lab-chat-group-head'), async () => {
        await expect(page.locator('.lab-roster-ghost')).toContainText('连同小探的团队一起移动（3）');
        await shot(page, info, 'drag-team-zh');
      });
      await expect.poll(() => names(group(page, '笔记'))).toEqual(expect.arrayContaining(['小探', '量尺', '探针']));
      await expect(page.getByRole('status').filter({ hasText: '小探的团队（3）已移到“笔记”。' })).toBeVisible();
    });

    test('words the team note and the group menus in Chinese', async ({ page }) => {
      await page.goto(url('&team=1'));
      await expect(page.locator('.lab-chat-group-title').last()).toHaveText('未分组');
      await row(group(page, '研究'), '量尺').click({ button: 'right' });
      await page.getByRole('menuitem', { name: '移到分组…', exact: true }).click();
      await expect(sheet(page).locator('[data-team-note]')).toHaveText('会连同小探的团队一起移动（3）。');
      await expect(sheet(page).getByRole('button', { name: '新建分组…', exact: true })).toBeVisible();
      await sheet(page).getByRole('button', { name: '取消', exact: true }).click();
      await page.locator('.lab-sidebar-header').getByRole('button', { name: '添加', exact: true }).click();
      expect(await page.getByRole('menuitem').allTextContents()).toEqual(['新助手', '新建分组']);
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: '分组操作：研究', exact: true }).click();
      expect(await page.getByRole('menuitem').allTextContents()).toEqual(expect.arrayContaining(['在这个分组里新建助手…', '删除分组']));
      await page.keyboard.press('Escape');
      expect(await englishWords(page, { allow: ['Mac', 'mini', 'claude', 'Claude', 'Code', 'Codex'] })).toEqual([]);
    });
  });
});
