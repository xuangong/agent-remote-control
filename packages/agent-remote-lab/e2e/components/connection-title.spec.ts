// Component projects: webkit-desktop, webkit-mobile
import { expect, test, type Page } from '@playwright/test';

// The connection title (connection-title.md) in Bot mode's real layout inside the real gateway, driven by the browser's own network events:
// within a second of going offline the title of the screen on screen says so, live statuses read as the last ones known, a message that has
// not reached the Relay waits for the network, and all of it leaves by itself when the network is back.
const open = async (page: Page, query: string) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/auth/status', route => route.fulfill({ json: { basePath: '/u/' + 'a'.repeat(64) + '/', expiresAt: Date.now() + 600_000, refreshAfterMs: 300_000 } }));
  await page.goto(`/e2e/fixtures/connection-title.html?mode=bot${query}`);
  await expect(page.locator('.gateway-private')).toBeAttached();
};
const SOON = { timeout: 1_000 };
const shots = process.env.CONNECTION_SHOTS;
const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  const kind = (page.viewportSize()?.width ?? 1440) <= 760 ? 'phone' : 'desktop';
  await page.screenshot({ path: `${shots}/${test.info().project.name}-${await page.evaluate(() => document.documentElement.lang)}-${kind}-${name}.png` });
};

for (const locale of ['en-US', 'zh-CN'] as const) {
  test.describe(locale, () => {
    test.use({ locale });
    const words = locale === 'en-US'
      ? { waiting: 'Waiting for network…', working: 'Working', lastKnown: /^Last known: Working, just now$/, sendWaiting: 'Waiting for network', sending: 'Sending…' }
      : { waiting: '等待网络…', working: '忙碌', lastKnown: /^最后在线时：忙碌，刚刚$/, sendWaiting: '等待网络', sending: '正在发送…' };

    test('the conversation\'s title says it waits for the network within a second, never Working, and goes back by itself', async ({ page, context }) => {
      await open(page, '&section=notes&bot=builder');
      const bot = page.locator('[data-workbench-mode="bot"]');
      const line = bot.locator('.lab-assistant-sentence');
      const delivery = bot.locator('.agent-outgoing-message .agent-message-delivery');
      await expect(line).toHaveText(words.working);
      await expect(delivery).toHaveText(words.sending);

      await context.setOffline(true);
      await expect(line).toHaveText(words.waiting, SOON);
      await expect(line).toBeInViewport();
      await expect(line).toHaveAttribute('title', words.lastKnown);
      await expect(bot.locator('.lab-assistant-top-bar')).not.toContainText(words.working);
      await expect(delivery).toHaveText(words.sendWaiting, SOON);
      // The top bar shows it in its own title, so the page's top does not say it again.
      await expect(page.locator('.gateway-connection')).toHaveCount(0);
      await shoot(page, 'conversation-offline');

      await context.setOffline(false);
      await expect(line).toHaveText(words.working, SOON);
      await expect(delivery).toHaveText(words.sending);
      await expect(page.locator('.lab-connection-title')).toHaveCount(0);
    });

    test('a screen without a conversation says it at the top within a second, over the top bar, and takes no clicks', async ({ page, context }) => {
      await open(page, '');
      await context.setOffline(true);
      const title = page.locator('.gateway-connection .lab-connection-title');
      await expect(title).toHaveText(words.waiting, SOON);
      await expect(title).toBeInViewport();
      const box = (await title.boundingBox())!;
      expect(box.y).toBeLessThan(60);
      await shoot(page, 'list-offline');
      await expect(page.locator('.gateway-connection')).toHaveCSS('pointer-events', 'none');
      await context.setOffline(false);
      await expect(page.locator('.gateway-connection')).toHaveCount(0, SOON);
    });
  });
}
