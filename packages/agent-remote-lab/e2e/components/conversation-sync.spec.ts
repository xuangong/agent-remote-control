// Component projects: webkit-desktop, webkit-mobile
import { mkdirSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';

// A conversation opened from this device's saved copy while the Relay's newer turns are still on their way (Bot mode's real layout on builder
// states, `window.syncing.arrive(n)` is the Relay's first page): the header says so, a saved request waits, the composer stays usable, the reading
// position holds, and offline the header says it shows saved history instead.
const shots = process.env.SYNCING_SHOTS;
const open = async (page: Page, query = '') => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/e2e/fixtures/conversation-sync.html?mode=bot&section=notes&bot=chief${query}`);
  const bot = page.locator('[data-workbench-mode="bot"]');
  const phone = (page.viewportSize()?.width ?? 1440) <= 760;
  // The address names the assistant, so the conversation is already the screen on a phone too.
  const scroller = bot.locator('.lab-timeline-scroll:visible');
  await expect(scroller.locator('[data-entry-key]').first()).toBeVisible();
  return { bot, scroller, sentence: bot.locator('.lab-assistant-sentence'), phone };
};
const arrive = (page: Page, turns = 3) => page.evaluate(count => (window as unknown as { syncing: { arrive(turns: number): void } }).syncing.arrive(count), turns);
/** The row at the top of the reader's view and how far below the top it is: the place the reader sees. */
const place = (scroller: Locator) => scroller.evaluate(node => {
  const top = node.getBoundingClientRect().top;
  const rendered = (item: HTMLElement) => typeof item.checkVisibility !== 'function' || item.checkVisibility({ contentVisibilityAuto: true });
  const row = [...node.querySelectorAll<HTMLElement>('[data-entry-key]')].find(item => rendered(item) && item.getBoundingClientRect().bottom > top + 1);
  return { key: row?.dataset.entryKey, offset: Math.round((row?.getBoundingClientRect().top ?? 0) - top), latest: Math.abs(node.scrollTop) < 2 };
});
const readBack = (scroller: Locator) => scroller.evaluate(node => new Promise<void>(settled => {
  node.addEventListener('scroll', () => requestAnimationFrame(() => requestAnimationFrame(() => settled())), { once: true });
  node.dispatchEvent(new WheelEvent('wheel', { deltaY: -700, bubbles: true, cancelable: true }));
  node.scrollBy({ top: -700, behavior: 'instant' });
}));
const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  const kind = (page.viewportSize()?.width ?? 1440) <= 760 ? 'phone' : 'desktop';
  const language = await page.evaluate(() => document.documentElement.lang.startsWith('zh') ? 'zh' : 'en');
  await page.screenshot({ path: `${shots}/${kind}-${language}-${name}.png` });
};

for (const locale of ['en-US', 'zh-CN'] as const) {
  test.describe(locale, () => {
    test.use({ locale });
    const words = locale === 'en-US'
      ? { preparing: 'Preparing…', failed: 'The agent failed', hostOffline: 'Computer offline', syncing: 'Syncing…', offline: 'Offline, showing saved history', checking: 'Checking that this is still waiting for you…' }
      : { preparing: '正在准备…', failed: 'Agent 出错了', hostOffline: '电脑未连接', syncing: '正在同步…', offline: '离线，显示已保存的记录', checking: '正在确认这是否仍在等你回复…' };

    test('shows the saved turns at once with Syncing in the header, and ends it when the newer turns arrive', async ({ page }) => {
      const { scroller, sentence } = await open(page);
      await expect(sentence).toHaveText(words.syncing);
      await expect(page.locator('[data-workbench-mode="bot"] [data-testid="prompt-input"], [data-workbench-mode="bot"] [role="textbox"]').first()).toBeVisible();
      await shoot(page, 'syncing');
      const before = await scroller.locator('[data-entry-key]').count();
      await arrive(page, 3);
      await expect(sentence).not.toHaveText(words.syncing);
      await expect.poll(() => scroller.locator('[data-entry-key]').count()).toBeGreaterThan(before);
      await shoot(page, 'caught-up');
    });

    test('keeps the assistant\'s own words in the header while the Controller starts the runtime, never a runtime state, and the composer stays usable', async ({ page }) => {
      const { bot, sentence } = await open(page);
      await arrive(page, 1);
      await expect(sentence).not.toHaveText(words.syncing);
      const settled = await sentence.textContent();
      await page.evaluate(() => (window as unknown as { syncing: { prepare(on: boolean): void } }).syncing.prepare(true));
      await expect(page.locator('[data-workbench-mode="bot"] [data-testid="prompt-input"], [data-workbench-mode="bot"] [role="textbox"]').first()).toBeVisible();
      await expect(sentence).toHaveText(settled ?? '');
      await expect(sentence).not.toHaveText(words.preparing);
      await expect(sentence).not.toHaveAttribute('data-sync');
      await shoot(page, 'preparing');
      const input = bot.locator('[data-testid="prompt-input"], [role="textbox"]').first();
      await input.click();
      await page.keyboard.type('Typed while preparing');
      // The saved copy still says the runtime failed; no old failure is shown, the button is enabled like Enter, and the message is the
      // owner's own bubble in the conversation at once, never a chip waiting beside the composer for the runtime (N2).
      await expect(bot.locator('[data-testid="prompt-submit"]')).toBeEnabled();
      await expect(bot).not.toContainText(words.failed);
      await bot.locator('[data-testid="prompt-submit"]').click();
      await expect(bot.locator('.agent-message-user', { hasText: 'Typed while preparing' })).toBeVisible();
      await expect(bot.locator('[data-testid="pending-send"]')).toHaveCount(0);
      await page.evaluate(() => (window as unknown as { syncing: { prepare(on: boolean): void } }).syncing.prepare(false));
      await expect(sentence).not.toHaveText(words.preparing);
      await expect(sentence).not.toHaveAttribute('data-sync');
    });

    test('says the computer is not connected, not Syncing, while the saved copy waits and the computer is away', async ({ page }) => {
      const { sentence } = await open(page, '&host=offline');
      await expect(sentence).toHaveText(words.hostOffline);
      await shoot(page, 'host-offline');
      await arrive(page, 1);
      await expect(sentence).not.toHaveText(words.hostOffline);
    });

    test('keeps the composer usable while syncing', async ({ page }) => {
      const { bot, sentence } = await open(page);
      await expect(sentence).toHaveText(words.syncing);
      const input = bot.locator('[data-testid="prompt-input"], [role="textbox"]').first();
      await input.click();
      await page.keyboard.type('A message typed while syncing');
      await expect(input).toContainText('A message typed while syncing').catch(async () => expect(input).toHaveValue('A message typed while syncing'));
      await expect(bot.locator('[data-testid="prompt-submit"]')).toBeEnabled();
    });

    test('a reader at the end follows the new end', async ({ page }) => {
      const { scroller } = await open(page);
      expect((await place(scroller)).latest).toBe(true);
      await arrive(page, 3);
      await expect(scroller.locator('[data-entry-key="a17"]')).toBeAttached();
      await expect.poll(async () => (await place(scroller)).latest).toBe(true);
      const box = await scroller.locator('[data-entry-key="a17"]').boundingBox(), area = await scroller.boundingBox();
      expect(box!.y + box!.height).toBeLessThanOrEqual(area!.y + area!.height + 1);
      expect(box!.y + box!.height).toBeGreaterThan(area!.y);
    });

    test('a reader further back keeps their place and sees the pill for what arrived below', async ({ page }) => {
      const { bot, scroller } = await open(page);
      await readBack(scroller);
      await expect.poll(async () => (await place(scroller)).latest).toBe(false);
      const reading = await place(scroller);
      // Every frame after the arrival keeps the same row at the same height: no jump, no flash.
      await scroller.evaluate(node => {
        const moves: number[] = [];
        const row = () => { const top = node.getBoundingClientRect().top; const item = [...node.querySelectorAll<HTMLElement>('[data-entry-key]')].find(entry => entry.getBoundingClientRect().bottom > top + 1); return item ? Math.round(item.getBoundingClientRect().top - top) : NaN; };
        const first = row(); let frames = 0;
        const watch = () => { moves.push(Math.abs(row() - first)); if (++frames < 40) requestAnimationFrame(watch); };
        (window as unknown as { drift: number[] }).drift = moves; requestAnimationFrame(watch);
      });
      await arrive(page, 3);
      await page.waitForTimeout(700);
      const drift = await page.evaluate(() => (window as unknown as { drift: number[] }).drift);
      expect(Math.max(...drift)).toBeLessThanOrEqual(2);
      const now = await place(scroller);
      expect(now).toMatchObject({ key: reading.key, latest: false });
      expect(Math.abs(now.offset - reading.offset)).toBeLessThanOrEqual(2);
      await expect(bot.locator('.lab-back-to-latest')).toBeVisible();
      await shoot(page, 'reading-back');
    });

    test('says it shows saved history while offline, and syncs once the network answers', async ({ page, context }) => {
      const { sentence } = await open(page);
      await expect(sentence).toHaveText(words.syncing);
      await context.setOffline(true);
      await expect(sentence).toHaveText(words.offline);
      await shoot(page, 'offline');
      await context.setOffline(false);
      await expect(sentence).toHaveText(words.syncing);
      await arrive(page, 2);
      await expect(sentence).not.toHaveText(words.syncing);
    });

    test('a request the saved copy held is not answerable until the Relay confirms the copy', async ({ page }) => {
      const { bot, sentence } = await open(page, '&request=1');
      await expect(sentence).toHaveText(words.syncing);
      const card = bot.locator('.agent-turn-requests');
      await expect(card).toContainText(words.checking);
      const buttons = card.locator('button');
      expect(await buttons.count()).toBeGreaterThan(0);
      for (const button of await buttons.all()) await expect(button).toBeDisabled();
      await arrive(page, 1);
      await expect(card).not.toContainText(words.checking);
      for (const button of await buttons.all()) await expect(button).toBeEnabled();
    });
  });
}
