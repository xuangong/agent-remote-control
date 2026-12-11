// Component projects: webkit-desktop, webkit-mobile
import { expect, test } from '@playwright/test';

// A conversation that was shown comes back whole: the person leaves it for another conversation, returns, and in every frame after the
// return the rows are there (no blank), the header never says Syncing for messages the page already holds, and the reading position is the one left.
// Bot mode over the real Workbench on a recorded transport; no Relay runs.
const url = '/e2e/fixtures/window-tiles.html?tiles=3&bots=1&mode=bot&users=4';

test('a conversation left for another one comes back with all its rows at once, not syncing, where it was read', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(url);
  const phone = (page.viewportSize()?.width ?? 1440) <= 760;
  const bot = page.locator('[data-workbench-mode="bot"]');
  const scroller = bot.locator('.lab-timeline-scroll:visible');
  const open = async (index: number) => {
    if (phone && await scroller.count()) await bot.getByRole('button', { name: 'Back to chats' }).first().click();
    await bot.locator('[data-bot-place]').nth(index).click();
    await expect(scroller).toHaveCount(1);
  };
  const place = () => scroller.evaluate(node => {
    const top = node.getBoundingClientRect().top;
    const rendered = (item: HTMLElement) => typeof item.checkVisibility !== 'function' || item.checkVisibility({ contentVisibilityAuto: true });
    const row = [...node.querySelectorAll<HTMLElement>('[data-entry-key]')].find(item => rendered(item) && item.getBoundingClientRect().bottom > top + 1);
    return { key: row?.dataset.entryKey, offset: Math.round((row?.getBoundingClientRect().top ?? 0) - top), latest: Math.abs(node.scrollTop) < 2 };
  });

  await open(0);
  await expect(scroller.locator('[data-entry-key]').first()).toBeVisible();
  const held = await scroller.locator('[data-entry-key]').count();
  expect(held).toBeGreaterThan(10);
  // Reading back, as the reader's own scroll.
  await scroller.evaluate(node => new Promise<void>(settled => {
    node.addEventListener('scroll', () => requestAnimationFrame(() => requestAnimationFrame(() => settled())), { once: true });
    node.dispatchEvent(new WheelEvent('wheel', { deltaY: -900, bubbles: true, cancelable: true }));
    node.scrollBy({ top: -900, behavior: 'instant' });
  }));
  await expect.poll(async () => (await place()).latest).toBe(false);
  const left = await place();

  await open(1);
  // From the return on, every frame is sampled: the rows of the visible conversation and the words of the header.
  await page.evaluate(() => {
    const frames: { rows: number; sentence: string }[] = [];
    Object.assign(window, { returning: frames });
    const sample = () => {
      const visible = [...document.querySelectorAll<HTMLElement>('[data-workbench-mode="bot"] .lab-timeline-scroll')].find(node => node.offsetParent !== null);
      if (visible) frames.push({ rows: visible.querySelectorAll('[data-entry-key]').length, sentence: document.querySelector('[data-workbench-mode="bot"] .lab-assistant-sentence')?.textContent ?? '' });
      requestAnimationFrame(sample);
    };
    sample();
  });
  await open(0);
  await expect.poll(async () => { const now = await place(); return now.key === left.key && now.latest === left.latest && Math.abs(now.offset - left.offset) <= 2; }).toBe(true);
  await page.waitForTimeout(600);
  const frames = await page.evaluate(() => (window as unknown as { returning: { rows: number; sentence: string }[] }).returning);
  // The frames of the conversation just left (chat 1) hold rows too; the first frame of the return is not blank either way.
  expect(frames.length).toBeGreaterThan(0);
  expect(frames.filter(frame => frame.rows === 0)).toEqual([]);
  expect(frames.filter(frame => /Syncing|同步/.test(frame.sentence))).toEqual([]);
  expect(await scroller.locator('[data-entry-key]').count()).toBeGreaterThanOrEqual(held);
});
