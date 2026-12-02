// Component projects: webkit-desktop, orchard-phone-webkit
import { expect, test, type Locator, type Page } from '@playwright/test';
import { englishWords } from './english-words.js';

// Groups as one concept (I5): Chats lists the Window groups in their order, the default group ("Ungrouped") last, and every group
// operation is reachable from the sidebar on a desktop and on a phone.

const phone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 430;
const url = (query = '') => `/e2e/fixtures/assistant-conversation.html?layout=bot&mode=bot&groups=1${query}`;
const titles = async (chats: Locator) => (await chats.locator('.lab-chat-group-title').allTextContents()).map(text => text.trim());
const names = (section: Locator) => section.locator('.lab-bot-name').allTextContents();
const chatGroup = (page: Page, title: string) => page.locator('.lab-chat-group').filter({ has: page.locator('.lab-chat-group-title', { hasText: new RegExp(`^\\s*${title}\\s*$`) }) });
const sheet = (page: Page) => page.locator('dialog.orchard-sheet[open]');
/** Opens a ⋯ menu once its button has come into view (a menu closes when its button moves), then chooses an item. */
async function choose(button: Locator, item: string) {
  await button.scrollIntoViewIfNeeded();
  await expect(button).toBeInViewport();
  await button.click();
  await button.page().getByRole('menuitem', { name: item, exact: true }).click();
}
const groupAction = (page: Page, group: string, item: string) => choose(page.getByRole('button', { name: `Group actions: ${group}`, exact: true }), item);
/** An assistant's menu in the sidebar is its context menu. */
async function assistantAction(page: Page, name: string, item: string) {
  const row = page.locator('.lab-chat-group .lab-bot-row', { has: page.locator('.lab-bot-name', { hasText: new RegExp(`^${name}$`) }) }).first();
  await row.scrollIntoViewIfNeeded();
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

test('sections Chats by group in the groups\' order, each by activity, with the default group last', async ({ page }, testInfo) => {
  await page.goto(url());
  const chats = page.locator('.lab-bot-roster-list');
  await expect(chats.locator('.lab-chat-group')).toHaveCount(3);
  expect((await chats.locator('.lab-chat-group-title').allTextContents()).map(text => text.trim())).toEqual(['Notes', 'Research', 'Ungrouped']);
  // Chief is pinned; Reviewer has the latest reply; the rest keep roster order.
  expect(await names(chats.locator('.lab-chat-group').nth(0))).toEqual(['Chief', 'Reviewer', 'Builder']);
  expect(await names(chats.locator('.lab-chat-group').nth(2))).toEqual(['Ink', 'Rice']);
  await page.screenshot({ path: testInfo.outputPath(`chats-by-group-${phone(page) ? 'phone' : 'desktop'}.png`) });
});

test('manages groups from the sidebar: mute, notifications, add, move and remove an assistant, delete a group', async ({ page }, testInfo) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(url());
  const chats = page.locator('.lab-bot-roster-list');
  await expect(chats.locator('.lab-chat-group')).toHaveCount(3);
  await page.screenshot({ path: testInfo.outputPath(`chats-by-group-${phone(page) ? 'phone' : 'desktop'}.png`) });

  // Create a group; it shows in the sidebar while it is empty.
  await choose(page.locator('.lab-sidebar-header').getByRole('button', { name: 'Add', exact: true }), 'New group');
  await sheet(page).getByRole('textbox', { name: 'Group name' }).fill('Ops');
  await sheet(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect.poll(() => titles(chats)).toEqual(['Notes', 'Research', 'Ops', 'Ungrouped']);

  // Mute and notifications.
  await groupAction(page, 'Notes', 'Mute');
  await expect(chatGroup(page, 'Notes').getByRole('img', { name: 'Muted' })).toBeVisible();
  await groupAction(page, 'Research', 'Notifications…');
  await sheet(page).getByRole('button', { name: 'Only when it needs you', exact: true }).click();
  await expect(sheet(page).getByRole('button', { name: 'Only when it needs you', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: testInfo.outputPath(`group-notifications-${phone(page) ? 'phone' : 'desktop'}.png`) });
  await sheet(page).getByRole('button', { name: 'Done', exact: true }).click();

  // Add, move and remove an assistant.
  await groupAction(page, 'Ops', 'Add assistants…');
  await sheet(page).getByRole('button', { name: 'Add Ink', exact: true }).click();
  await sheet(page).getByRole('button', { name: 'Done', exact: true }).click();
  await expect.poll(() => names(chatGroup(page, 'Ops'))).toEqual(['Ink']);
  await assistantAction(page, 'Ink', 'Move to group…');
  await sheet(page).getByRole('button', { name: 'Research', exact: true }).click();
  await expect.poll(() => names(chatGroup(page, 'Research'))).toEqual(['Scout', 'Gauge', 'Ink']);
  await assistantAction(page, 'Ink', 'Remove from “Research”');
  await expect.poll(() => names(chatGroup(page, 'Ungrouped'))).toEqual(['Rice', 'Ink']);
  // Ops is empty again, so it goes at once; a group with assistants asks first, and Cancel keeps it.
  await groupAction(page, 'Notes', 'Delete group');
  await expect(sheet(page)).toContainText('move to “Ungrouped”');
  await sheet(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await groupAction(page, 'Ops', 'Delete group');
  await expect.poll(() => titles(chats)).toEqual(['Notes', 'Research', 'Ungrouped']);
  await assistantAction(page, 'Rice', 'Pin to top');
  await assistantAction(page, 'Rice', 'Mute');
  await expect.poll(() => chatGroup(page, 'Ungrouped').locator('.lab-bot-row[data-muted]').count()).toBe(1);
  expect(await names(chatGroup(page, 'Ungrouped'))).toEqual(['Rice', 'Ink']);
  expect(errors).toEqual([]);
});

test('moves an open assistant from its card and keeps it open at its new place', async ({ page }) => {
  await page.goto(url('&section=research&bot=scout'));
  const title = page.locator('.lab-assistant-top-bar button.lab-assistant-title');
  await expect(title).toContainText('Scout');
  if (await title.getAttribute('aria-expanded') !== 'true') await title.click();
  const details = page.locator('.lab-assistant-details:visible, dialog.orchard-sheet[open]').first();
  // A phone's details sheet slides up; its menu opens once the sheet stands still.
  await details.evaluate(element => Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished)));
  await choose(details.getByRole('button', { name: 'More actions for Scout', exact: true }), 'Move to group…');
  await page.locator('dialog.orchard-sheet[open]').getByRole('button', { name: 'Notes', exact: true }).click();
  await expect(page).toHaveURL(/section=notes/);
  await expect(title).toContainText('Scout');
});

test.describe('in Chinese', () => {
  test.use({ locale: 'zh-CN' });
  test('words the groups in Chinese, with no stray English', async ({ page }) => {
    await page.goto(url());
    await expect(page.locator('.lab-chat-group-title').last()).toHaveText('未分组');
    await page.locator('.lab-sidebar-header').getByRole('button', { name: '添加', exact: true }).click();
    await expect(page.getByRole('menuitem', { name: '新建分组', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '分组操作：研究', exact: true }).click();
    expect(await page.getByRole('menuitem').allTextContents()).toEqual(expect.arrayContaining(['添加助手…', '重命名…', '免打扰', '通知…', '上移', '下移']));
    await page.keyboard.press('Escape');
    expect(await englishWords(page, { allow: ['Mac', 'mini', 'claude', 'Claude', 'Code', 'Codex'] })).toEqual([]);
  });
});
