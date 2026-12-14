// Component projects: webkit-desktop, orchard-phone-chromium, orchard-phone-webkit
import { expect, test } from '@playwright/test';

// Conversation-column V19 and V23: a new assistant's chat shows one empty state in the words of its row, with nothing to load above it;
// a desktop chat list opens its own menu, Mark all as read, from a ⋯ at its top beside Add.
const BOT = '/e2e/fixtures/assistant-conversation.html?layout=bot&mode=bot&section=notes&bot=chief&pending=none';
// ?empty=1 is a new assistant's chat: no earlier session, no row, though the page claims older history (?older=1).
const NEW_BOT = BOT.replace('bot=chief', 'bot=builder');

test('an empty chat shows one empty state, "No messages yet", and no control to load earlier rows', async ({ page }) => {
  await page.goto(NEW_BOT + '&empty=1&older=1');
  const conversation = page.locator('.lab-bot-conversation');
  await expect(conversation.locator('.agent-timeline-empty')).toHaveCount(1);
  await expect(conversation.locator('.agent-timeline-empty')).toBeVisible();
  await expect(conversation.locator('.agent-timeline-empty')).toHaveText('No messages yet');
  await expect(conversation.getByRole('button', { name: 'Load earlier activity' })).toHaveCount(0);
  await expect(conversation).not.toContainText('timeline activity');
});

test.describe('in Chinese', () => {
  test.use({ locale: 'zh-CN' });
  test('the same empty chat reads 还没有消息', async ({ page }) => {
    await page.goto(NEW_BOT + '&empty=1&older=1');
    const conversation = page.locator('.lab-bot-conversation');
    await expect(conversation.locator('.agent-timeline-empty')).toHaveText('还没有消息');
    await expect(conversation.getByRole('button', { name: '加载更早的内容' })).toHaveCount(0);
  });
});

test('a desktop chat list offers Mark all as read from the ⋯ at its top, beside Add, inside the list', async ({ page }) => {
  await page.goto(BOT);
  const header = page.locator('.lab-bot-roster .lab-sidebar-header');
  const more = header.getByRole('button', { name: 'Chat list menu' });
  if ((page.viewportSize()?.width ?? 0) < 600) {
    // A phone offers it as Read all beside Done in Edit mode instead.
    await expect(more).toHaveCount(0);
    return;
  }
  await expect(more).toBeVisible();
  const add = header.getByRole('button', { name: 'Add' });
  const [box, addBox, headerBox] = await Promise.all([more.boundingBox(), add.boundingBox(), header.boundingBox()]);
  expect(Math.abs(box!.y + box!.height / 2 - (addBox!.y + addBox!.height / 2))).toBeLessThanOrEqual(1);
  expect(box!.x + box!.width).toBeLessThanOrEqual(addBox!.x);
  expect(box!.x).toBeGreaterThanOrEqual(headerBox!.x);
  await more.click();
  const items = page.getByRole('menuitem');
  await expect(items).toHaveText(['Mark all as read']);
  await expect(items.first()).toBeEnabled();
  await expect(items.first()).not.toHaveAttribute('aria-disabled', 'true');
});
