// Component projects: webkit-desktop, webkit-mobile
import { expect, test, type Page } from '@playwright/test';

// A computer that lost its connection a moment ago says "Reconnecting…" in a quiet style; one that is gone says "Offline". On the fixture page of the
// computers list, on the computer's own page and in a session on it, in English and Chinese.
const open = (page: Page, query: string) => page.goto(`/e2e/fixtures/uninstalled-host.html?${query}`);
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const words = (locale: string) => locale.startsWith('zh')
  ? { reconnecting: '正在重新连接…', offline: '离线', notice: '正在重新连接，连上后消息会立即送达' }
  : { reconnecting: 'Reconnecting…', offline: 'Offline', notice: 'is reconnecting. Messages will be delivered as soon as it is back.' };

for (const locale of ['en-US', 'zh-CN']) {
  test.describe(`${locale}`, () => {
    test.use({ locale });
    const w = words(locale);

    test('the card and the page of a computer that just dropped say Reconnecting, and never Offline', async ({ page }) => {
      await open(page, 'view=card&host=reconnecting');
      const card = page.locator('.lab-host-card[data-host-id="old"]'), gone = page.locator('.lab-host-card[data-host-id="laptop"]');
      await expect(card).toContainText(w.reconnecting);
      await expect(card).not.toContainText(w.offline);
      await expect(card).toHaveAttribute('data-reconnecting', 'true');
      await expect(gone).toContainText(w.offline);
      await expect(gone).not.toContainText(w.reconnecting);
      expect(await fits(page)).toBe(true);
      await card.locator('.lab-host-open').click();
      const head = page.locator('.lab-host-page-title');
      await expect(head).toContainText(w.reconnecting);
      await expect(head).not.toContainText(w.offline);
    });

    test('the same computer, once the grace is over, says Offline', async ({ page }) => {
      await open(page, 'view=card&host=offline');
      const card = page.locator('.lab-host-card[data-host-id="old"]');
      await expect(card).toContainText(w.offline);
      await expect(card).not.toContainText(w.reconnecting);
      await expect(card).not.toHaveAttribute('data-reconnecting', /.*/);
    });

    test('a session on a reconnecting computer says so quietly and keeps its composer', async ({ page }) => {
      await open(page, 'view=session&host=reconnecting');
      const notice = page.locator('.lab-composer-host-notice');
      await expect(notice).toContainText(w.notice);
      await expect(notice).not.toContainText(w.offline);
      await expect(page.getByRole('textbox').first()).toBeEnabled();
    });
  });
}
