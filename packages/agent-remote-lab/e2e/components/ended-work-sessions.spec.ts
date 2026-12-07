// Component projects: webkit-desktop, orchard-phone-webkit
import { expect, test, type Page, type TestInfo } from '@playwright/test';

// Ended work sessions (sub-sessions of a bot that ended) in Chats: marked Ended under their bot, folded behind Earlier half an hour after
// they ended like subagents, opened read-only with an Ended note where the composer was, and one of which no history is kept says it
// cannot be opened and offers Remove. Run in English and Chinese, on a desktop and a phone, in Chromium and WebKit.

const phone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 430;
const url = '/e2e/fixtures/assistant-conversation.html?layout=bot&mode=bot&groups=1&team=1&endedwork=1&pending=none';
const shot = (page: Page, info: TestInfo, locale: string, name: string) => page.screenshot({ path: `/tmp/ended-work-shots/${info.project.name}-${locale}-${name}.png` });

const words = {
  'en-US': { recent: 'Native process lifecycle', old: 'Archive the old logs', lost: 'Prune old branches', ended: 'Ended', unopenable: 'Cannot open', earlier: 'Earlier 1',
    remove: 'Remove', removeNamed: 'Remove Prune old branches', note: 'Ended. This sub-session takes no more messages; its conversation is kept to read.' },
  'zh-CN': { recent: '原生进程生命周期', old: '归档旧日志', lost: '清理旧分支', ended: '已结束', unopenable: '无法打开', earlier: '更早的 1 个',
    remove: '移除', removeNamed: '移除 清理旧分支', note: '已结束。这个子会话不再接收消息，对话记录仍可查看。' },
} as const;

for (const locale of ['en-US', 'zh-CN'] as const) test.describe(locale, () => {
  test.use({ locale });
  const w = words[locale];
  const branch = (page: Page) => page.locator('[data-work-sessions-of="chief"]');
  const row = (page: Page, title: string) => branch(page).locator('[data-work-session-place]').filter({ has: page.locator('.lab-subagent-title', { hasText: new RegExp(`^${title}$`) }) });

  test('marks ended work sessions, folds one that ended over half an hour ago behind Earlier, and offers Remove for one that cannot be opened', async ({ page }, info) => {
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await expect(row(page, w.recent)).toBeVisible();
    await expect(row(page, w.recent).locator('.lab-subagent-state')).toHaveText(w.ended);
    await expect(row(page, w.recent)).toHaveAttribute('data-state', 'ended');
    // Ended two hours ago: behind Earlier, found when it is opened.
    await expect(row(page, w.old)).toBeHidden();
    const earlier = branch(page).locator('.lab-subagents-earlier');
    await expect(earlier).toContainText(w.earlier);
    await earlier.getByRole('button', { name: new RegExp(w.earlier) }).click();
    await expect(row(page, w.old)).toBeVisible();
    await expect(row(page, w.old).locator('.lab-subagent-state')).toHaveText(w.ended);
    // No history is kept of this one: it says so, and Remove clears it from the list.
    await expect(row(page, w.lost).locator('.lab-subagent-state')).toHaveText(w.unopenable);
    const remove = row(page, w.lost).getByRole('button', { name: w.removeNamed, exact: true });
    await expect(remove).toBeVisible();
    await expect(remove).toHaveText(w.remove);
    const box = (await remove.boundingBox())!, view = page.viewportSize()!;
    expect(box.x + box.width).toBeLessThanOrEqual(view.width + 1);
    if (phone(page)) expect(box.height).toBeGreaterThanOrEqual(28);
    await shot(page, info, locale, 'rows');
    await remove.click();
    await expect(row(page, w.lost)).toHaveCount(0);
    await expect(row(page, w.recent)).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('opens an ended work session read-only: its conversation shows and an Ended note stands where the composer was', async ({ page }, info) => {
    await page.goto(url);
    await row(page, w.recent).locator('.lab-subagent-open').click();
    const conversation = page.locator('.lab-bot-conversation');
    await expect(conversation).toContainText(w.recent);
    const note = conversation.locator('.lab-composer-ended');
    await expect(note).toHaveText(w.note);
    await expect(note).toBeVisible();
    await expect(conversation.getByTestId('prompt-input')).toBeHidden();
    await expect(conversation.getByTestId('prompt-submit')).toBeHidden();
    // The note sits inside the conversation, within the screen, once a phone's conversation has slid in.
    const view = page.viewportSize()!;
    await expect.poll(async () => { const box = await note.boundingBox(); return box ? box.x + box.width : Infinity; }).toBeLessThanOrEqual(view.width + 1);
    const box = (await note.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(-1);
    expect(box.y + box.height).toBeLessThanOrEqual(view.height + 1);
    await shot(page, info, locale, 'read-only');
  });
});
