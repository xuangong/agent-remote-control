// Component projects: webkit-desktop, webkit-mobile
import { mkdirSync } from 'node:fs';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

// The fixed maintenance actions of a computer (docs/current/agent-remote/components/computer-page.md, C-MA1 to C-MA6): "Machine now" on Overview, the restart flow and the
// action history on Maintenance. In English and Chinese, desktop and phone, over in-memory services (the `settings-page` fixture), with no Relay.
const words = {
  en: { title: 'Machine now', refresh: 'Refresh', low: 'Only 5% of memory is free', end: 'End process', endNow: 'End process now', keep: 'Keep running', ended: 'Ended process 5151.', others: 'Everything else: 412 processes', endGroup: 'Confirm ending the process',
    restart: 'Restart Controller', restartNow: 'Restart now', restarting: 'Restarting…', back: 'Back online', cancel: 'Cancel', foreground: 'runs in the foreground', history: 'Recent actions', update: 'Update this computer to use this.',
    notes: { started: 'Restarting through launchd.', back: 'Restarted; back online as 0.3.30.', notOwned: 'Process 77 is not one this Controller started.', built: 'Built a diagnostics bundle of' },
    diagnostics: 'Download diagnostics', saved: 'Saved host-diagnostics-20261204T101500Z.zip' },
  zh: { title: '这台电脑现在的状态', refresh: '刷新', low: '空闲内存只剩 5%', end: '结束进程', endNow: '立即结束进程', keep: '继续运行', ended: '已结束进程 5151。', others: '其他进程：共 412 个', endGroup: '确认结束进程',
    restart: '重启 Controller', restartNow: '立即重启', restarting: '正在重启…', back: '已重新上线', cancel: '取消', foreground: '在前台运行', history: '最近的操作', update: '请先更新这台电脑',
    notes: { started: '正在通过 launchd 重启。', back: '已重启，并以 0.3.30 重新上线。', notOwned: '进程 77 不是这个 Controller 启动的。', built: '已生成' },
    diagnostics: '下载诊断包', saved: '已保存 host-diagnostics-20261204T101500Z.zip' },
} as const;
const shots = '/tmp/host-actions-shots';
const open = async (page: Page, query: string) => { await page.goto(`/e2e/fixtures/settings-page.html?${query}`); await expect(page.locator('.lab-host-page')).toBeVisible(); };
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
// A full-page screenshot resizes the viewport for a moment, which remounts the settings page and closes an open confirmation: take it only when no flow is in progress.
const shot = async (page: Page, info: TestInfo, locale: string, name: string, fullPage = true) => { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: `${shots}/${info.project.name}-${locale}-${name}.png`, fullPage }); };

for (const locale of ['en', 'zh'] as const) {
  test.describe(locale, () => {
    test.use({ locale: locale === 'zh' ? 'zh-CN' : 'en-US' });
    const w = words[locale];

    test('shows the machine now on Overview: its figures, the processes the Controller started and a count of the rest, in a layout that fits', async ({ page }, info) => {
      await open(page, 'host=mac&maintenance=1');
      const panel = page.locator(`section[aria-label="${w.title}"]`);
      await expect(panel.locator('.lab-setting-item')).toHaveCount(2);
      await expect(panel).toContainText('18.2');
      await expect(panel).toContainText('Fix the build');
      await expect(panel).toContainText(w.others);
      await expect(panel.getByRole('button', { name: w.end, exact: true })).toHaveCount(1);
      await expect(page.locator('[role="alert"]')).toHaveCount(0);
      expect(await fits(page)).toBe(true);
      await shot(page, info, locale, 'status');
    });

    test('warns when under ten per cent of memory is free', async ({ page }, info) => {
      await open(page, 'host=mac&maintenance=1&memory=low');
      await expect(page.locator(`section[aria-label="${w.title}"]`)).toContainText(w.low);
      expect(await fits(page)).toBe(true);
      await shot(page, info, locale, 'status-low-memory');
    });

    test('asks before ending a process, ends it, and reads the machine again', async ({ page }, info) => {
      await open(page, 'host=mac&maintenance=1');
      const panel = page.locator(`section[aria-label="${w.title}"]`);
      await panel.getByRole('button', { name: w.end, exact: true }).click();
      await expect(panel.getByRole('group', { name: w.endGroup })).toContainText(w.endNow);
      await shot(page, info, locale, 'end-process-confirm', false);
      await panel.getByRole('button', { name: w.keep }).click();
      await expect(panel.getByRole('button', { name: w.end, exact: true })).toBeVisible();
      await panel.getByRole('button', { name: w.end, exact: true }).click();
      await panel.getByRole('button', { name: w.endNow }).click();
      await expect(panel).toContainText(w.ended);
      await panel.getByRole('button', { name: w.refresh }).click();
      await expect(panel.locator('.lab-setting-item')).toHaveCount(1);
      await expect(panel.getByRole('button', { name: w.end, exact: true })).toHaveCount(0);
      expect(await fits(page)).toBe(true);
    });

    test('restarts the Controller in place: confirms first, shows Restarting…, then Back online, and records it in the history', async ({ page }, info) => {
      await open(page, 'host=mac&tab=maintenance&maintenance=1');
      const actions = page.locator('.lab-maintenance-action[data-action="restart"]');
      await actions.getByRole('button', { name: w.restart, exact: true }).click();
      await expect(actions.getByRole('group')).toBeVisible();
      await shot(page, info, locale, 'restart-confirm', false);
      await actions.getByRole('button', { name: w.cancel }).click();
      await expect(actions.getByRole('group')).toHaveCount(0);
      await actions.getByRole('button', { name: w.restart, exact: true }).click();
      await actions.getByRole('button', { name: w.restartNow }).click();
      await expect(actions.getByRole('status')).toContainText(w.restarting);
      await shot(page, info, locale, 'restarting', false);
      await expect(actions.getByRole('status')).toContainText(w.back, { timeout: 20_000 });
      const history = page.locator(`section[aria-label="${w.history}"]`);
      await expect(history.locator('.lab-setting-item').first()).toContainText(locale === 'zh' ? '重启中' : 'Restarting');
      await expect(history.locator('.lab-setting-item').first()).toContainText(w.notes.started);
      expect(await fits(page)).toBe(true);
      await shot(page, info, locale, 'back-online-history');
    });

    test('says why a Controller in the foreground cannot be restarted, and stays as it was', async ({ page }) => {
      await open(page, 'host=mac&tab=maintenance&maintenance=1&restart=foreground');
      const actions = page.locator('.lab-maintenance-action[data-action="restart"]');
      await actions.getByRole('button', { name: w.restart, exact: true }).click();
      await actions.getByRole('button', { name: w.restartNow }).click();
      await expect(actions.getByRole('alert')).toContainText(locale === 'zh' ? '前台运行' : w.foreground);
      await expect(actions.getByRole('button', { name: w.restart, exact: true })).toBeEnabled();
    });

    test('lists the action history and downloads the diagnostics bundle', async ({ page }, info) => {
      await open(page, 'host=mac&tab=maintenance&maintenance=1');
      await page.addInitScript(() => { URL.createObjectURL = () => 'blob:fixture'; });
      const history = page.locator(`section[aria-label="${w.history}"]`);
      await expect(history.locator('.lab-setting-item')).toHaveCount(2);
      await expect(history).toContainText(w.notes.back);
      await expect(history).toContainText(w.notes.notOwned);
      await page.evaluate(() => { URL.createObjectURL = () => 'blob:fixture'; HTMLAnchorElement.prototype.click = function () { document.body.dataset.downloaded = this.download; }; });
      await page.locator('.lab-maintenance-action[data-action="diagnostics"]').getByRole('button', { name: w.diagnostics }).click();
      await expect(page.locator('.lab-maintenance-action[data-action="diagnostics"]')).toContainText(w.saved);
      await expect(history.locator('.lab-setting-item')).toHaveCount(3);
      await expect(history.locator('.lab-setting-item').first()).toContainText(w.notes.built);
      expect(await page.evaluate(() => document.body.dataset.downloaded)).toBe('host-diagnostics-20261204T101500Z.zip');
      expect(await fits(page)).toBe(true);
      await shot(page, info, locale, 'maintenance-tab');
    });

    test('says to update an older Controller instead of offering the actions', async ({ page }) => {
      await open(page, 'host=mac');
      await expect(page.locator('.lab-host-page')).toContainText(w.update);
      await expect(page.getByRole('button', { name: w.refresh })).toHaveCount(0);
      await open(page, 'host=mac&tab=maintenance');
      await expect(page.locator('.lab-host-page')).toContainText(w.update);
      await expect(page.getByRole('button', { name: w.restart, exact: true })).toBeDisabled();
    });
  });
}
