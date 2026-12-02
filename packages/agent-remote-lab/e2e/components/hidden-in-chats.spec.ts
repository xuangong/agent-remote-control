// Component projects: webkit-desktop, orchard-phone-webkit
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { englishWords } from './english-words.js';

// What the Assistants page used to hold is in the Chats sidebar: a Hidden section at its foot lists the groups and the assistants
// Chats leaves out, each with a way back, and each group's heading menu says where the group shows (Window mode, Chats), so a
// group is never in no place. The fixture's ?hidden=1 hides Research in Chats (Window mode keeps it) and Builder in Notes.

const url = (query = '') => `/e2e/fixtures/assistant-conversation.html?layout=bot&mode=bot&hidden=1${query}`;
const shot = (page: Page, info: TestInfo, name: string) => page.screenshot({ path: `/tmp/no-directory-shots/${info.project.name}-${name}.png` });
const hiddenSection = (page: Page) => page.locator('.lab-bot-hidden');
const toggle = (page: Page) => hiddenSection(page).locator('.lab-hidden-toggle');
const titles = async (page: Page) => (await page.locator('.lab-chat-group-title').allTextContents()).map(text => text.trim());
const names = (section: Locator) => section.locator('.lab-bot-name').allTextContents();
const sheet = (page: Page) => page.locator('dialog.orchard-sheet[open]');
async function choose(button: Locator, item: string) {
  await button.scrollIntoViewIfNeeded();
  await expect(button).toBeInViewport();
  await button.click();
  await button.page().getByRole('menuitem', { name: item, exact: true }).click();
}
const groupMenu = (page: Page, title: string) => page.getByRole('button', { name: `Group actions: ${title}`, exact: true });

test('lists what Chats leaves out in a closed Hidden section at the foot, and opens it', async ({ page }, info) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(url());
  expect(await titles(page)).toEqual(['Notes', 'Ungrouped']);
  expect(await names(page.locator('.lab-chat-group').first())).not.toContain('Builder');
  await expect(toggle(page)).toContainText('Hidden (2)');
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(hiddenSection(page).locator('.lab-bot-row')).toHaveCount(0);
  // It is the last thing in the list.
  expect(await page.locator('.lab-bot-roster-list > *').last().evaluate(node => node.classList.contains('lab-bot-hidden'))).toBe(true);
  await toggle(page).scrollIntoViewIfNeeded();
  await toggle(page).click();
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(hiddenSection(page).locator('.lab-bot-row')).toHaveCount(2);
  await expect(hiddenSection(page)).toContainText('Research');
  await expect(hiddenSection(page)).toContainText('Builder');
  await shot(page, info, 'hidden-open');
  // Open or closed is kept on this device.
  await page.reload();
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true');
  expect(errors).toEqual([]);
});

test('shows a hidden group and a hidden assistant in Chats again, and the section goes when nothing is hidden', async ({ page }, info) => {
  await page.goto(url());
  await toggle(page).scrollIntoViewIfNeeded();
  await toggle(page).click();
  await choose(hiddenSection(page).getByRole('button', { name: 'Group actions: Research', exact: true }), 'Show in Chats');
  await expect.poll(() => titles(page)).toEqual(['Notes', 'Research', 'Ungrouped']);
  await expect(toggle(page)).toContainText('Hidden (1)');
  await choose(hiddenSection(page).getByRole('button', { name: 'More actions for Builder', exact: true }), 'Show in Chats');
  await expect.poll(() => names(page.locator('.lab-chat-group').first())).toContain('Builder');
  await expect(hiddenSection(page)).toHaveCount(0);
  await shot(page, info, 'hidden-restored');
});

test('hides a group in Chats from its menu, which lands it in the Hidden section, and keeps one place for every group', async ({ page }, info) => {
  await page.goto(url());
  await groupMenu(page, 'Notes').click();
  await shot(page, info, 'group-menu-appearance');
  expect(await page.getByRole('menuitem').allTextContents()).toEqual(expect.arrayContaining(['Hide in Window mode', 'Hide in Chats']));
  await page.keyboard.press('Escape');
  await choose(groupMenu(page, 'Notes'), 'Hide in Window mode');
  await groupMenu(page, 'Notes').click();
  // Notes now shows in Chats alone, so it cannot leave Chats.
  await expect(page.getByRole('menuitem', { name: 'Show in Window mode', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Hide in Chats', exact: true })).toHaveAttribute('aria-disabled', 'true');
  await page.getByRole('menuitem', { name: 'Show in Window mode', exact: true }).click();
  await choose(groupMenu(page, 'Notes'), 'Hide in Chats');
  // Only the default group is left, which a list of one group shows with no heading.
  await expect.poll(() => page.locator('.lab-bot-roster-list .lab-bot-name').allTextContents()).toEqual(['Ink', 'Rice']);
  await expect(toggle(page)).toContainText('Hidden (2)');
});

test('an old address of the Assistants page opens Chats, with no error', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/e2e/fixtures/assistant-conversation.html?layout=bot&page=assistants&section=notes');
  await expect(page.locator('.lab-bot-roster')).toBeVisible();
  await expect(page.locator('.lab-directory')).toHaveCount(0);
  await expect(page.locator('.lab-chat-group[data-focus] .lab-chat-group-title')).toContainText('Notes');
  expect(new URL(page.url()).searchParams.get('page')).not.toBe('assistants');
  expect(errors).toEqual([]);
});

test.describe('in Chinese', () => {
  test.use({ locale: 'zh-CN' });
  test('words the Hidden section and the appearance items in Chinese', async ({ page }, info) => {
    await page.goto(url());
    await expect(toggle(page)).toContainText('已隐藏');
    await toggle(page).scrollIntoViewIfNeeded();
    await toggle(page).click();
    await expect(hiddenSection(page).locator('.lab-bot-row')).toHaveCount(2);
    await shot(page, info, 'hidden-open-zh');
    await page.getByRole('button', { name: '分组操作：笔记', exact: true }).click();
    expect(await page.getByRole('menuitem').allTextContents()).toEqual(expect.arrayContaining(['在窗口里隐藏', '在聊天里隐藏']));
    await shot(page, info, 'group-menu-appearance-zh');
    await page.keyboard.press('Escape');
    expect(await englishWords(page, { allow: ['Mac', 'mini', 'claude', 'Claude', 'Code', 'Codex'] })).toEqual([]);
  });
});
