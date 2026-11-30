// Component projects: webkit-desktop, webkit-mobile
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

// A computer whose Controller was uninstalled is not an offline one. On its fixture page: the Settings card says Uninstalled with the day, offers
// Remove and how to reinstall and no Update; a session on it shows its own notice with the history readable and the composer disabled; a bot on it
// says so in its conversation and on the details' Now tab, with Remove and Open Computers as its only actions. An offline computer keeps its words and
// an enabled composer. Set UNINSTALL_SHOTS=<directory> to save the screenshots of each surface.
const shots = process.env.UNINSTALL_SHOTS;
const open = (page: Page, query: string) => page.goto(`/e2e/fixtures/uninstalled-host.html?${query}`);
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
async function shoot(page: Page, name: string, isMobile: boolean | undefined, locale: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: `${shots}/${name}-${isMobile ? 'phone' : 'desktop'}-${locale.startsWith('zh') ? 'zh' : 'en'}.png`, fullPage: name === 'card' });
}
const words = (locale: string) => locale.startsWith('zh')
  ? { uninstalled: '已卸载', date: '2026年11月28日', notice: '已于 2026年11月28日 卸载', offline: '离线', open: '打开电脑设置', remove: '移除助手…' }
  : { uninstalled: 'Uninstalled', date: 'Nov 28, 2026', notice: 'was uninstalled on Nov 28, 2026', offline: 'Offline', open: 'Open Computers', remove: 'Remove assistant…' };

for (const locale of ['en-US', 'zh-CN']) {
  test.describe(`${locale}`, () => {
    test.use({ locale });
    const w = words(locale);

    test('the card says Uninstalled with the day, and an offline computer still says Offline', async ({ page, isMobile }) => {
      await open(page, 'view=card');
      const gone = page.locator('.lab-host-card[data-host-id="old"]'), idle = page.locator('.lab-host-card[data-host-id="laptop"]');
      await expect(gone).toContainText(w.uninstalled);
      await expect(gone).toContainText(w.date);
      await expect(gone).not.toContainText(w.offline);
      await expect(gone.getByRole('button', { name: /Update|更新/ })).toHaveCount(0);
      await expect(idle).not.toContainText(w.uninstalled);
      expect(await fits(page)).toBe(true);
      await shoot(page, 'card', isMobile, locale);
      await gone.locator('.lab-host-open').click();
      const pageHead = page.locator('.lab-host-page');
      await expect(pageHead).toContainText(w.uninstalled);
      await expect(pageHead.getByRole('button', { name: locale === 'zh-CN' ? '移除这台电脑' : 'Remove computer' })).toBeVisible();
      await expect(pageHead.getByRole('button', { name: /Update|更新/ })).toHaveCount(0);
      expect(await fits(page)).toBe(true);
      await shoot(page, 'computer-page', isMobile, locale);
    });

    test('a session on it shows the uninstalled notice, keeps its history and disables the composer; an offline Host keeps the composer', async ({ page, isMobile }) => {
      await open(page, 'view=session');
      const notice = page.locator('.lab-uninstalled-notice');
      await expect(notice).toContainText(w.notice);
      await expect(notice).not.toContainText(w.offline);
      await expect(page.locator('.agent-turn').first()).toBeVisible();
      await expect(page.getByRole('textbox').last()).toBeDisabled();
      await expect(notice.getByRole('button', { name: w.open })).toBeVisible();
      expect(await fits(page)).toBe(true);
      await shoot(page, 'session', isMobile, locale);
      await notice.getByRole('button', { name: w.open }).click();
      expect(await page.evaluate(() => (window as unknown as { opened: string[] }).opened)).toEqual(['computers']);
      await open(page, 'view=session&host=offline');
      await expect(page.locator('.lab-uninstalled-notice')).toHaveCount(0);
      await expect(page.locator('.lab-composer-host-notice')).toBeVisible();
      await expect(page.getByRole('textbox').last()).toBeEnabled();
    });

    test('a bot on it says so in its conversation and on the Now tab, with Remove and Open Computers only', async ({ page, isMobile }) => {
      await open(page, 'view=bot-conversation');
      await expect(page.locator('.lab-uninstalled-notice')).toContainText(w.notice);
      await expect(page.getByRole('textbox').last()).toBeDisabled();
      expect(await fits(page)).toBe(true);
      await shoot(page, 'bot-conversation', isMobile, locale);
      await open(page, 'view=bot-details');
      const notice = page.locator('.lab-details-panel .lab-uninstalled-notice');
      await expect(notice).toContainText(w.date);
      await expect(notice.getByRole('button')).toHaveText([w.remove, w.open]);
      expect(await fits(page)).toBe(true);
      await shoot(page, 'bot-details', isMobile, locale);
      await notice.getByRole('button', { name: w.remove }).click();
      expect(await page.evaluate(() => (window as unknown as { opened: string[] }).opened)).toEqual(['remove']);
      await open(page, 'view=bot-details&host=offline');
      await expect(page.locator('.lab-uninstalled-notice')).toHaveCount(0);
    });
  });
}
