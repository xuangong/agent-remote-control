// Component projects: webkit-desktop
import { expect, test, type Page } from '@playwright/test';

// Session observability on the website (docs/current/agent-remote/components/computer-page.md, P15-P18): a computer's Maintenance tab lists its recent
// problems and opens one as a readable record, its Overview says the last day's opens in one line, and the error of a session that did not open has a
// "Report this problem" action. In English and Chinese, over in-memory services (the `settings-page` and `session-report` fixtures), with no Relay.
const words = {
  en: { tabs: ['Overview', 'Coding agents', 'Connections', 'Maintenance'], recent: 'Recent problems', stopped: 'Stopped at: Starting', code: 'The native CLI stopped answering.', details: 'Details',
    stages: 'Stages', relay: 'Relay', stats: 'Last 24 hours: 73% of 257 opens succeeded', report: 'Report this problem', reported: 'Reported. Reference: inc-m1abc2de-7f3a', unavailable: 'needs a Controller update' },
  zh: { tabs: ['概览', '编程助手', '连接', '维护'], recent: '最近的问题', stopped: '停在：启动会话', code: '本机上的命令行不再响应。', details: '详情',
    stages: '阶段', relay: '中继', stats: '最近 24 小时：257 次打开中成功 73%', report: '报告这个问题', reported: '已报告。编号：inc-m1abc2de-7f3a', unavailable: '需要先更新 Controller' },
} as const;
const open = async (page: Page, query: string) => { await page.goto(`/e2e/fixtures/settings-page.html?${query}`); await expect(page.locator('.lab-host-page')).toBeVisible(); };
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);

for (const locale of ['en', 'zh'] as const) {
  test.describe(locale, () => {
    test.use({ locale: locale === 'zh' ? 'zh-CN' : 'en-US' });
    const w = words[locale];

    test('lists the recent problems on Maintenance and opens one as a record that fits the screen', async ({ page }) => {
      await open(page, 'host=mac&tab=maintenance&incidents=1');
      const list = page.locator(`section[aria-label="${w.recent}"]`);
      await expect(list.locator('.lab-setting-item')).toHaveCount(2);
      await expect(list.locator('.lab-setting-item').first()).toContainText(w.code);
      await expect(list.locator('.lab-setting-item').first()).toContainText(w.stopped);
      expect(await fits(page)).toBe(true);
      await list.getByRole('button', { name: w.details }).first().click();
      const dialog = page.locator('dialog[open]');
      await expect(dialog.getByRole('heading', { name: w.stages, exact: true })).toBeVisible();
      await expect(dialog.getByRole('heading', { name: w.relay, exact: true })).toBeVisible();
      await expect(dialog).toContainText('req-7c1f2a9e-0b3d-4e55-9a10-3f2b6c8d1e44');
      await expect(dialog).toContainText('rpc_timeout');
      const box = (await dialog.boundingBox())!;
      const viewport = page.viewportSize()!;
      expect(box.x).toBeGreaterThanOrEqual(-1);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
      expect(await fits(page)).toBe(true);
      await dialog.getByRole('button').first().click();
      await expect(page.locator('dialog[open]')).toHaveCount(0);
    });

    test('says the last day\'s opens in one line on Overview', async ({ page }) => {
      await open(page, 'host=mac&incidents=1');
      await expect(page.locator('.lab-host-page')).toContainText(w.stats);
      await expect(page.locator('.lab-host-page')).toContainText('native_unresponsive');
      expect(await fits(page)).toBe(true);
    });

    test('shows nothing of it for a Controller that records no incidents', async ({ page }) => {
      await open(page, 'host=mac&tab=maintenance');
      await expect(page.locator('.lab-host-page')).toHaveAttribute('data-tab', 'maintenance');
      await expect(page.locator(`section[aria-label="${w.recent}"]`)).toHaveCount(0);
    });

    test('reports a session that did not open with its request id and nothing else, and confirms', async ({ page }) => {
      await page.goto('/e2e/fixtures/session-report.html');
      await page.getByRole('button', { name: w.report }).click();
      await expect(page.locator('[role="status"]')).toHaveText(w.reported);
      expect(await page.evaluate(() => window.sentReports)).toEqual([{ requestId: 'req-7c1f2a9e-0b3d-4e55-9a10-3f2b6c8d1e44' }]);
      expect(await fits(page)).toBe(true);
    });

    test('disables the report for a Host that is an older Controller, and says why', async ({ page }) => {
      await page.goto('/e2e/fixtures/session-report.html?capable=0');
      await expect(page.getByRole('button', { name: w.report })).toBeDisabled();
      await expect(page.locator('.lab-session-notice')).toContainText(w.unavailable);
    });
  });
}
