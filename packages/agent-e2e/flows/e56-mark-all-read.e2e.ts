// E56, clearing unread chats in one step on two devices of one account (conversation-column.md V22, push-notifications.md N3), through
// the real page, Relay and Controller with a scripted provider. Chief and Tracker reply to the owner's messages from the command line, so
// both chats are unread on a desktop and on a phone: each tab's title starts with "(2)" and each app badge says 2. "Mark all as read" in
// the desktop list's menu takes the rows, the titles and both badges to nothing. A long press on the phone marks Tracker unread, which the
// desktop shows at once and keeps after a reload; "Read all" in the phone's Edit mode reads it again everywhere. The badge calls are recorded in place of
// the Badging API. `E2E_BROWSER=webkit` runs both devices in WebKit.
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { team } from './bot-team.js';
import { launchBrowser, openPageIn, resetWindows } from './browser.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true,
    turns: text => text.includes('Plan the launch.') ? [{ reply: 'The launch plan is ready.' }]
      : text.includes('Check the build.') ? [{ reply: 'The build is green.' }] : undefined,
    sessions: {
      chief: { title: 'Chief', history: [{ role: 'user', text: 'Hello.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Hello.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
    } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

/** A context whose pages record each app badge they set (0 when cleared), in place of the Badging API. */
async function device(phone: boolean): Promise<{ context: BrowserContext; page: Page }> {
  const viewport = phone ? { width: 390, height: 844 } : { width: 1280, height: 800 };
  const context = await browser.newContext({ viewport, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
  await context.addInitScript(() => {
    const badges: number[] = [];
    Object.assign(window, { badges });
    Object.defineProperty(navigator, 'setAppBadge', { configurable: true, value: async (count?: number) => { badges.push(count ?? -1); } });
    Object.defineProperty(navigator, 'clearAppBadge', { configurable: true, value: async () => { badges.push(0); } });
  });
  if (!phone) await resetWindows(context, stack.origin);
  const { page } = await openPageIn(context, stack.origin + '/?mode=bot', { viewport, ...(phone ? { mobile: true } : {}) });
  return { context, page };
}
const badge = (page: Page) => page.evaluate(() => (window as unknown as { badges: number[] }).badges.at(-1) ?? 0);
const count = async (page: Page) => Number(/^\((\d+)\) /.exec(await page.title())?.[1] ?? 0);
const row = (page: Page, name: string) => page.locator('.lab-bot-row:visible', { hasText: name }).first();
const unread = async (page: Page) => (await page.locator('.lab-bot-row[data-unread="true"]:visible').allInnerTexts()).map(text => text.split('\n')[0]!.trim()).sort();
/** What each device shows: the unread rows, the title's count and the badge. */
const shows = (page: Page) => Promise.all([unread(page), count(page), badge(page)]);

/** A finger held on a row for longer than a long press, as pointer events the page receives from a touch screen. */
async function longPress(locator: ReturnType<typeof row>) {
  await locator.evaluate(async element => {
    const box = element.getBoundingClientRect(), point = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
    const pointer = (type: string) => element.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 7, isPrimary: true, ...point }));
    pointer('pointerdown');
    await new Promise(resolve => setTimeout(resolve, 700));
    pointer('pointerup');
  });
}

it('E56: Mark all as read on a desktop clears every row, the titles and the badges on both devices; a long press marks one unread and Read all reads it again', async () => {
  const desktop = await device(false);
  await team(stack, desktop.context);
  const phone = await device(true);
  try {
    await row(desktop.page, 'Chief').waitFor();
    await row(phone.page, 'Tracker').waitFor();
    // Both bots reply to the owner's messages from the command line, with neither chat on any screen: two unread chats everywhere.
    for (const [session, text] of [['chief', 'Plan the launch.'], ['tracker', 'Check the build.']] as const) {
      expect((await stack.sessionCommand(['send', `${stack.hostId}/${stack.provider.providerId}/${session}`, text])).code).toBe(0);
    }
    for (const page of [desktop.page, phone.page]) {
      await expect.poll(() => shows(page), { timeout: 20_000 }).toEqual([['Chief', 'Tracker'], 2, 2]);
    }

    // Mark all as read, from the desktop list's own menu: a right-click on the list, here on its Other sessions line.
    await desktop.page.locator('.lab-bot-other > summary').click({ button: 'right' });
    await desktop.page.getByRole('menuitem', { name: 'Mark all as read', exact: true }).click();
    for (const page of [desktop.page, phone.page]) await expect.poll(() => shows(page), { timeout: 10_000 }).toEqual([[], 0, 0]);
    // Read, not lost: the rows still say the replies.
    expect(await row(phone.page, 'Tracker').innerText()).toContain('The build is green.');

    // A long press on the phone opens Tracker's menu: Mark as unread. The desktop shows it unread at once, and both count it.
    await longPress(row(phone.page, 'Tracker'));
    const menu = phone.page.getByRole('menu', { name: 'More actions for Tracker' });
    await expect.poll(() => menu.getByRole('menuitem').first().innerText(), { timeout: 5_000 }).toBe('Mark as unread');
    await menu.getByRole('menuitem', { name: 'Mark as unread', exact: true }).click();
    for (const page of [phone.page, desktop.page]) await expect.poll(() => shows(page), { timeout: 10_000 }).toEqual([['Tracker'], 1, 1]);
    // The mark is the account's: a desktop page loaded again finds Tracker still unread, counted in its title and badge.
    await desktop.page.reload({ waitUntil: 'domcontentloaded' });
    await row(desktop.page, 'Tracker').waitFor();
    await expect.poll(() => shows(desktop.page), { timeout: 10_000 }).toEqual([['Tracker'], 1, 1]);
    // The long press opened nothing else: the phone is still on its list.
    expect(await phone.page.locator('.lab-bot-conversation:visible').count()).toBe(0);

    // Read all, in the phone's Edit mode, reads it again on every device.
    await phone.page.getByRole('button', { name: 'Edit', exact: true }).click();
    await phone.page.getByRole('button', { name: 'Read all', exact: true }).click();
    for (const page of [phone.page, desktop.page]) await expect.poll(() => shows(page), { timeout: 10_000 }).toEqual([[], 0, 0]);
    await expect.poll(() => phone.page.getByRole('button', { name: 'Read all', exact: true }).isDisabled()).toBe(true);
  } finally { await phone.context.close(); await desktop.context.close(); }
}, 90_000);
