// Component projects: webkit-desktop, webkit-mobile
import { expect, test, type Locator, type Page } from '@playwright/test';

// Opening a conversation again lands where a common IM app does (conversation-column V17), in Bot mode's real layout on builder states:
// the conversation opens from this device's saved copy and `window.syncing.arrive(n)` is the Relay's first page with n newer turns.
// A reload is the reopen; the reading position is kept in the tab's storage as the app keeps it.
const fixture = (saved: number) => `/e2e/fixtures/conversation-sync.html?mode=bot&section=notes&bot=chief&reading=1&saved=${saved}`;
const open = async (page: Page, saved: number) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(fixture(saved));
  const bot = page.locator('[data-workbench-mode="bot"]');
  const scroller = bot.locator('.lab-timeline-scroll:visible');
  await expect(scroller.locator('[data-entry-key]').first()).toBeVisible();
  return { bot, scroller };
};
const arrive = (page: Page, turns: number) => page.evaluate(count => (window as unknown as { syncing: { arrive(turns: number): void } }).syncing.arrive(count), turns);
/** The row at the top of the reader's view, how far below the top it is, and whether the reader is at the latest message. */
const place = (scroller: Locator) => scroller.evaluate(node => {
  const top = node.getBoundingClientRect().top;
  const rendered = (item: HTMLElement) => typeof item.checkVisibility !== 'function' || item.checkVisibility({ contentVisibilityAuto: true });
  const row = [...node.querySelectorAll<HTMLElement>('[data-entry-key]')].find(item => rendered(item) && item.getBoundingClientRect().bottom > top + 1);
  return { key: row?.dataset.entryKey, offset: Math.round((row?.getBoundingClientRect().top ?? 0) - top), latest: Math.abs(node.scrollTop) < 2 };
});
const settle = (scroller: Locator) => scroller.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
/** Waits until the scroll stops moving (a key scrolls smoothly over several frames). */
const still = (scroller: Locator) => scroller.evaluate(node => new Promise<void>(done => {
  let last = node.scrollTop, quiet = 0;
  const frame = () => { quiet = node.scrollTop === last ? quiet + 1 : 0; last = node.scrollTop; if (quiet >= 10) done(); else requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
}));
const readBack = (scroller: Locator) => scroller.evaluate(node => new Promise<void>(settled => {
  node.addEventListener('scroll', () => requestAnimationFrame(() => requestAnimationFrame(() => settled())), { once: true });
  node.dispatchEvent(new WheelEvent('wheel', { deltaY: -700, bubbles: true, cancelable: true }));
  node.scrollBy({ top: -700, behavior: 'instant' });
}));
/** The reading position this tab keeps for the conversation. */
const kept = (page: Page) => page.evaluate(() => {
  const value = sessionStorage.getItem('agent-remote:recovery:conversation-sync:reading') ?? '[]';
  return (JSON.parse(value) as [string, { following: boolean; latest?: string }][])[0]?.[1];
});
/** Opens the conversation once, takes the newer turns the Relay has, and leaves it further back (`back`) or at the latest. */
async function leave(page: Page, back: boolean) {
  const { scroller } = await open(page, 14);
  await arrive(page, 2);
  await expect.poll(async () => (await place(scroller)).latest).toBe(true);
  if (back) {
    await readBack(scroller);
    await expect.poll(async () => (await kept(page))?.following).toBe(false);
  } else {
    // A touch at the latest message that does not scroll pauses following without the reader going anywhere.
    await scroller.evaluate(node => node.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true })));
    await expect.poll(async () => (await kept(page))?.following).toBe(false);
  }
  return place(scroller);
}

for (const locale of ['en-US', 'zh-CN'] as const) {
  test.describe(locale, () => {
    test.use({ locale });
    const words = locale === 'en-US' ? { firstUnread: 'First unread', latest: 'Back to latest' } : { firstUnread: '第一条未读', latest: '回到最新' };

    test('a reader who left further back lands at the latest message when newer ones arrived, with a quiet way up to the first of them', async ({ page }) => {
      await leave(page, true);
      const { bot, scroller } = await open(page, 16);
      // More than a screen of newer turns, so that the first of them is above the screen.
      await arrive(page, 8);
      await expect.poll(async () => (await place(scroller)).latest).toBe(true);
      await settle(scroller);
      await expect(bot.getByRole('button', { name: words.latest })).toHaveCount(0);
      const firstUnread = bot.getByRole('button', { name: words.firstUnread });
      await expect(firstUnread).toBeVisible();
      await firstUnread.click();
      await expect(firstUnread).toHaveCount(0);
      // The first newer message shows whole near the top of the reader's view (a turn that renders as it comes into view may move it a little).
      const below = () => scroller.evaluate(node => (node.querySelector<HTMLElement>('[data-entry-key="u17"]')!.getBoundingClientRect().top - node.getBoundingClientRect().top) / node.clientHeight);
      await expect.poll(below).toBeGreaterThanOrEqual(0);
      expect(await below()).toBeLessThan(0.25);
    });

    test('a reader who left further back gets their place back when nothing new arrived', async ({ page }) => {
      const before = await leave(page, true);
      const { bot, scroller } = await open(page, 16);
      await settle(scroller);
      const now = await place(scroller);
      expect(now).toMatchObject({ key: before.key, latest: false });
      expect(Math.abs(now.offset - before.offset)).toBeLessThanOrEqual(2);
      await expect(bot.getByRole('button', { name: words.firstUnread })).toHaveCount(0);
    });

    // Once the reader moves while the copy settles, newer turns arrive below them as in V13: they keep their place and get the pill.
    const movesDuringOpening = {
      'a scroll key': async (scroller: Locator) => {
        await scroller.focus();
        await scroller.press('ArrowDown');
      },
      'a drag of the scrollbar': (scroller: Locator) => scroller.evaluate(node => new Promise<void>(settled => {
        const bounds = node.getBoundingClientRect();
        node.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'mouse', bubbles: true, clientX: bounds.right - 4, clientY: bounds.top + bounds.height / 2 }));
        node.addEventListener('scroll', () => requestAnimationFrame(() => requestAnimationFrame(() => settled())), { once: true });
        node.scrollBy({ top: -300, behavior: 'instant' });
        window.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'mouse' }));
      })),
    };
    for (const [input, move] of Object.entries(movesDuringOpening)) {
      test(`a reader who moves by ${input} while it opens keeps their place when newer turns arrive`, async ({ page }) => {
        await leave(page, true);
        const { bot, scroller } = await open(page, 16);
        await settle(scroller);
        expect((await place(scroller)).latest).toBe(false);
        await move(scroller);
        await still(scroller);
        const moved = await place(scroller);
        expect(moved.latest).toBe(false);
        await arrive(page, 3);
        await expect(bot.getByRole('button', { name: words.latest })).toBeVisible();
        const now = await place(scroller);
        expect(now).toMatchObject({ key: moved.key, latest: false });
        expect(Math.abs(now.offset - moved.offset)).toBeLessThanOrEqual(2);
        await expect(bot.getByRole('button', { name: words.firstUnread })).toHaveCount(0);
      });
    }

    test('a reader who left at the latest message reopens at the latest, also when newer ones arrive while it opens', async ({ page }) => {
      await leave(page, false);
      const { scroller } = await open(page, 16);
      await settle(scroller);
      expect((await place(scroller)).latest).toBe(true);
      await arrive(page, 3);
      await expect.poll(async () => (await place(scroller)).latest).toBe(true);
    });
  });
}
