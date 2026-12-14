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
      ? { waiting: 'Waiting for network…', working: 'Working', lastKnown: /^Last known: Working, just now$/, sendWaiting: 'Waiting for network', sending: 'Sending…',
        online: 'Online', onlineKnown: 'Last known: Online, just now', release: 'Let it sleep', connecting: 'Connecting…', offline: 'Offline' }
      : { waiting: '等待网络…', working: '忙碌', lastKnown: /^最后在线时：忙碌，刚刚$/, sendWaiting: '等待网络', sending: '正在发送…',
        online: '在线', onlineKnown: '最后在线时：在线，刚刚', release: '让它休眠', connecting: '连接中…', offline: '离线' };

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

    test('a new page says Connecting, never Offline, until its activity channel first opens; then a Host the Relay calls offline reads Offline (N23, T13)', async ({ page }) => {
      // Sampled every animation frame from the first paint: no frame may say Offline while the link has not opened yet.
      await page.addInitScript(() => {
        const seen: string[] = [];
        (window as unknown as { seenLines: string[] }).seenLines = seen;
        const read = () => { const line = document.querySelector('[data-workbench-mode="bot"] .lab-assistant-sentence'); if (line && seen.at(-1) !== line.textContent) seen.push(line.textContent ?? ''); requestAnimationFrame(read); };
        requestAnimationFrame(read);
      });
      await open(page, '&section=notes&bot=builder&host=offline');
      const line = page.locator('[data-workbench-mode="bot"] .lab-assistant-sentence');
      await expect(line).toHaveText(words.connecting);
      await expect(line).toBeInViewport();
      await page.waitForTimeout(1_500);
      await expect(line).toHaveText(words.connecting);
      await expect(page.locator('[data-workbench-mode="bot"] .lab-assistant-top-bar')).not.toContainText(words.offline);
      expect(await page.evaluate(() => (window as unknown as { seenLines: string[] }).seenLines)).not.toContain(words.offline);
      await page.evaluate(() => (window as unknown as { reportRelayLink(link: string): void }).reportRelayLink('up'));
      await expect(line).toHaveText(words.offline, SOON);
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

    test('the connection is said once: past the device link notice\'s grace the list and the conversation show only the title', async ({ page, context }) => {
      await page.clock.install();
      for (const query of ['', '&section=notes&bot=builder']) {
        await open(page, query);
        await context.setOffline(true);
        await expect(page.locator('.lab-connection-title')).toHaveCount(1, SOON);
        // The device link notice comes 5 s after the link goes down; it stays in the account's place and never adds a line to the screen.
        await page.clock.runFor(6_000);
        await expect(page.locator('.lab-connection-title')).toHaveCount(1);
        await expect(page.locator('.lab-device-link:visible')).toHaveCount(0);
        await expect(page.locator('[data-workbench-mode="bot"]')).not.toContainText(locale === 'en-US' ? /Offline|saved chats/ : /离线|已保存的聊天/);
        // The account adds no offline mark of its own: Me on the phone has no dot, and the rail's dot only dims.
        await expect(page.locator('.lab-tab-bar .lab-link-dot')).toHaveCount(0);
        const railDot = page.locator('.lab-rail-avatar .lab-link-dot');
        if (await railDot.count()) {
          await expect(railDot).toHaveAttribute('data-link', 'offline');
          expect(await railDot.evaluate(dot => {
            const dim = document.createElement('span');
            dim.style.background = 'var(--orchard-control-border)';
            document.body.append(dim);
            const expected = getComputedStyle(dim).backgroundColor;
            dim.remove();
            return getComputedStyle(dot).backgroundColor === expected;
          })).toBe(true);
        }
        await shoot(page, `once-${query ? 'conversation' : 'list'}`);
        await context.setOffline(false);
      }
    });

    test('the details read the same connection: the presence once as the last one known, no action, and live again when it is back', async ({ page, context }) => {
      await open(page, '&view=details');
      const role = page.locator('.lab-assistant-card-role');
      const now = page.locator('.lab-status-now-line');
      const release = page.locator('[data-presence-action="release"]');
      await expect(role).toHaveText(words.online);
      await expect(now.locator('strong')).toHaveText(words.online);
      await expect(release).toBeEnabled();

      await context.setOffline(true);
      await expect(role).toHaveText(words.onlineKnown, SOON);
      // The card says the last known state once; the status log does not repeat it.
      await expect(now.locator('.lab-status-chip')).toHaveCount(0, SOON);
      await expect(page.getByText(words.onlineKnown, { exact: true })).toHaveCount(1);
      await expect(release).toBeDisabled();
      await expect(release).toHaveAttribute('title', words.waiting);
      await shoot(page, 'details-offline');

      await context.setOffline(false);
      await expect(role).toHaveText(words.online, SOON);
      await expect(now.locator('strong')).toHaveText(words.online);
      await expect(release).toBeEnabled();
      await expect(release).toHaveText(words.release);
    });
  });
}
