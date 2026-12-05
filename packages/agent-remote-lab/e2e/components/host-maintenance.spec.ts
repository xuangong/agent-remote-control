// Component projects: webkit-desktop, webkit-mobile
import { mkdirSync } from 'node:fs';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

// The fixed maintenance actions of a computer (docs/current/agent-remote/components/computer-page.md, C-MA1 to C-MA6): "Machine now" on Overview, the restart flow and the
// action history on Maintenance. In English and Chinese, desktop and phone, over in-memory services (the `settings-page` fixture), with no Relay.
const words = {
  en: { warm: 'Sessions kept ready 5/8 · 2 starting · 1 gave up after repeated failures', warmOff: 'Keeping sessions ready is off', title: 'What uses this machine', refresh: 'Refresh', low: 'Only 5% of memory is free', end: 'End process', endNow: 'End process now', keep: 'Keep running', ended: 'Ended process 5151.', others: 'Other 61 programs', endGroup: 'Confirm ending the process',
    restart: 'Restart Controller', restartNow: 'Restart now', restarting: 'Restarting…', back: 'Back online', cancel: 'Cancel', foreground: 'runs in the foreground', history: 'Recent actions', update: 'Update this computer to use this.', processes: 'What uses this machine',
    notes: { started: 'Restarting through launchd.', back: 'Restarted; back online as 0.3.30.', notOwned: 'Process 77 is not one this Controller started.', built: 'Built a diagnostics bundle of' },
    diagnostics: 'Download diagnostics', saved: 'Saved host-diagnostics-20261204T101500Z.zip',
    program: { button: 'End program Google Chrome', group: 'Confirm ending Google Chrome', ask: 'End “Google Chrome”? Its 38 processes (CPU 31%, memory 3.9 GB)', lost: 'Unsaved work in this program may be lost', now: 'End program now', keep: 'Keep running',
      result: '“Google Chrome”: 37 of 38 processes ended, 2 of them by force; 1 already gone, 0 refused, 0 still running.', connection: 'may carry your connection to this computer', refusal: 'This program is part of the system, so it cannot be ended from here.',
      update: 'Update this computer to end programs from here.', note: '“Google Chrome”: 37 of 38 processes ended (2 by force)' } },
  zh: { warm: '提前准备好的会话 5/8 · 2 个正在准备 · 1 个多次失败后已放弃', warmOff: '提前准备已关闭', title: '谁在占用这台电脑', refresh: '刷新', low: '空闲内存只剩 5%', end: '结束进程', endNow: '立即结束进程', keep: '继续运行', ended: '已结束进程 5151。', others: '其他 61 个程序', endGroup: '确认结束进程',
    restart: '重启 Controller', restartNow: '立即重启', restarting: '正在重启…', back: '已重新上线', cancel: '取消', foreground: '在前台运行', history: '最近的操作', update: '请先更新这台电脑', processes: '谁在占用这台电脑',
    notes: { started: '正在通过 launchd 重启。', back: '已重启，并以 0.3.30 重新上线。', notOwned: '进程 77 不是这个 Controller 启动的。', built: '已生成' },
    diagnostics: '下载诊断包', saved: '已保存 host-diagnostics-20261204T101500Z.zip',
    program: { button: '结束程序 Google Chrome', group: '确认结束 Google Chrome', ask: '结束“Google Chrome”吗？它的 38 个进程（CPU 31%，内存 3.9 GB）', lost: '没保存的内容可能会丢失', now: '立即结束程序', keep: '继续运行',
      result: '“Google Chrome”：38 个进程中已结束 37 个（其中 2 个被强制结束），1 个已不在，0 个被拒绝，0 个仍在运行。', connection: '可能承载着你到这台电脑的连接', refusal: '这个程序属于系统，不能在这里结束。',
      update: '请先更新这台电脑，才能在这里结束程序。', note: '“Google Chrome”：38 个进程中已结束 37 个（其中 2 个被强制结束）' } },
} as const;
const shots = '/tmp/host-actions-shots';
const programShots = '/tmp/end-program-shots';
const open = async (page: Page, query: string) => { await page.goto(`/e2e/fixtures/settings-page.html?${query}`); await expect(page.locator('.lab-host-page')).toBeVisible(); };
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
// A full-page screenshot resizes the viewport for a moment, which remounts the settings page and closes an open confirmation: take it only when no flow is in progress.
const programShot = async (page: Page, info: TestInfo, locale: string, name: string, fullPage = true) => { mkdirSync(programShots, { recursive: true }); await page.screenshot({ path: `${programShots}/${info.project.name}-${locale}-${name}.png`, fullPage }); };
// A full-page screenshot resizes the viewport and remounts the page, which closes an open confirmation: those two are taken as the viewport shows them.
const shot = async (page: Page, info: TestInfo, locale: string, name: string, fullPage = true) => { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: `${shots}/${info.project.name}-${locale}-${name}.png`, fullPage }); };

for (const locale of ['en', 'zh'] as const) {
  test.describe(locale, () => {
    test.use({ locale: locale === 'zh' ? 'zh-CN' : 'en-US' });
    const w = words[locale];

    test('shows how many sessions the computer keeps ready ahead of the person, beside the machine figures, and that it is off when the owner turned it off', async ({ page }, info) => {
      await open(page, 'host=mac&maintenance=1&warm=1');
      const panel = page.locator(`section[aria-label="${w.title}"]`);
      await expect(panel.locator('[data-warm-count]')).toHaveText(w.warm);
      expect(await fits(page)).toBe(true);
      await shot(page, info, locale, 'warm-count');
      await open(page, 'host=mac&maintenance=1&warm=off');
      await expect(page.locator(`section[aria-label="${w.title}"] [data-warm-count]`)).toHaveText(w.warmOff);
    });

    test('shows the machine now on Overview: its figures, the processes the Controller started and a count of the rest, in a layout that fits', async ({ page }, info) => {
      await open(page, 'host=mac&maintenance=1');
      const panel = page.locator(`section[aria-label="${w.title}"]`);
      await expect(panel.locator('.lab-machine-row')).toHaveCount(6);
      await expect(panel).toContainText('18.2');
      await expect(panel).toContainText('Google Chrome');
      await expect(panel).toContainText('Fix the build');
      await expect(panel).toContainText(w.others);
      await expect(panel.getByRole('button', { name: w.end, exact: true })).toHaveCount(1);
      await expect(page.locator('[role="alert"]')).toHaveCount(0);
      expect(await fits(page)).toBe(true);
      await shot(page, info, locale, 'status');
    });

    test('lays the two curves side by side on a wide page and stacked on a phone, and shows a curve for each row', async ({ page }) => {
      await open(page, 'host=mac&maintenance=1&live=1');
      const panel = page.locator(`section[aria-label="${w.title}"]`);
      await expect(panel.locator('.lab-machine-chart-svg[data-size="large"]')).toHaveCount(2);
      const narrow = await page.evaluate(() => innerWidth <= 640);
      await expect(panel.locator('.lab-machine-spark .lab-machine-chart-svg')).toHaveCount(6);
      for (const spark of await panel.locator('.lab-machine-spark .lab-machine-chart-svg').all()) await expect(spark).toBeVisible();
      const [first, second] = await panel.locator('.lab-machine-chart').evaluateAll(items => items.map(item => { const box = item.getBoundingClientRect(); return { top: box.top, bottom: box.bottom, left: box.left, right: box.right }; }));
      if (narrow) expect(second!.top).toBeGreaterThanOrEqual(first!.bottom - 1);
      else { expect(Math.abs(second!.top - first!.top)).toBeLessThan(2); expect(second!.left).toBeGreaterThanOrEqual(first!.right - 1); }
      expect(await fits(page)).toBe(true);
    });

    test('is live while watched: the curve grows, the rows reorder only when one is clearly ahead, and nothing is asked while the page is hidden', async ({ page }, info) => {
      await page.clock.install({ time: new Date('2026-12-05T10:00:00Z') });
      await open(page, 'host=mac&maintenance=1&live=1');
      const panel = page.locator(`section[aria-label="${w.title}"]`);
      const reads = () => page.evaluate(() => (window as unknown as { machineReads?: number }).machineReads ?? 0);
      const pointsOf = () => panel.locator('.lab-machine-chart-svg[data-size="large"] .lab-machine-chart-line').first().getAttribute('d').then(d => (d ?? '').split('L').length);
      const order = () => panel.locator('.lab-machine-row').evaluateAll(rows => rows.map(row => row.getAttribute('data-key')));
      await expect(panel.locator('.lab-machine-row')).toHaveCount(6);
      const first = await reads(), grown = [await pointsOf()];
      expect((await order()).slice(0, 2)).toEqual(['a3f9c2d10', 'p5151']);
      // Four samples where the session is near Chrome: it moves a little, the list does not.
      for (let sample = 0; sample < 4; sample++) { await page.clock.runFor(2000); grown.push(await pointsOf()); expect((await order()).slice(0, 2)).toEqual(['a3f9c2d10', 'p5151']); }
      expect(grown[grown.length - 1]).toBeGreaterThan(grown[0]!);
      // Then the session is clearly ahead: the rows swap once.
      await page.clock.runFor(2000);
      await expect.poll(async () => (await order()).slice(0, 2)).toEqual(['p5151', 'a3f9c2d10']);
      expect(await reads()).toBeGreaterThan(first + 4);
      await shot(page, info, locale, 'live', false);
      // A hidden page asks for nothing; a shown page reads again.
      await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
      const paused = await reads();
      await page.clock.runFor(30_000);
      expect(await reads()).toBe(paused);
      await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); document.dispatchEvent(new Event('visibilitychange')); });
      await expect.poll(reads).toBeGreaterThan(paused);
    });

    test('moves the curve only by a transition, and not at all for a reader who prefers reduced motion', async ({ page }) => {
      await page.clock.install({ time: new Date('2026-12-05T10:00:00Z') });
      await open(page, 'host=mac&maintenance=1&live=1');
      const slide = page.locator(`section[aria-label="${w.title}"] .lab-machine-chart-slide`).first();
      await page.clock.runFor(2000);
      await expect.poll(() => slide.evaluate(element => getComputedStyle(element).transitionProperty)).toBe('transform');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      expect(await slide.evaluate(element => getComputedStyle(element).transitionProperty)).toBe('none');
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
      await expect(panel.locator('.lab-machine-row')).toHaveCount(5);
      await expect(panel.getByRole('button', { name: w.end, exact: true })).toHaveCount(0);
      expect(await fits(page)).toBe(true);
    });

    test('ends a program of the machine: asks first with its count and figures, says unsaved work may be lost, then says how many processes ended', async ({ page }, info) => {
      await open(page, 'host=mac&maintenance=1&endProgram=1');
      const panel = page.locator(`section[aria-label="${w.title}"]`);
      // Only a program the Controller would take has the action: not WindowServer, not the Controller's own helpers.
      await expect(panel.getByRole('button', { name: w.program.button, exact: true })).toHaveCount(1);
      await expect(panel.locator('.lab-machine-row[data-key="a77b0e450"] button')).toHaveCount(0);
      await expect(panel.locator('.lab-machine-row[data-key="a0c5d8e20"] button')).toHaveCount(0);
      await panel.getByRole('button', { name: w.program.button, exact: true }).click();
      const group = panel.getByRole('group', { name: w.program.group });
      await expect(group).toContainText(w.program.ask);
      await expect(group).toContainText(w.program.lost);
      await expect(group).not.toContainText(w.program.connection);
      expect(await fits(page)).toBe(true);
      await programShot(page, info, locale, 'confirm', false);
      await group.getByRole('button', { name: w.program.keep }).click();
      await expect(group).toHaveCount(0);
      await expect(panel.locator('.lab-machine-row')).toHaveCount(6);
      await panel.getByRole('button', { name: w.program.button, exact: true }).click();
      await panel.getByRole('button', { name: w.program.now }).click();
      await expect(panel.getByRole('status').filter({ hasText: w.program.result })).toBeVisible();
      await expect(panel.locator('.lab-machine-row')).toHaveCount(5);
      expect(await fits(page)).toBe(true);
      await programShot(page, info, locale, 'result');
    });

    test('warns that ending a VPN or remote-access program may cut the owner\'s own connection', async ({ page }, info) => {
      await open(page, 'host=mac&maintenance=1&endProgram=1&warn=1');
      const panel = page.locator(`section[aria-label="${w.title}"]`);
      await panel.getByRole('button', { name: w.program.button, exact: true }).click();
      await expect(panel.getByRole('group', { name: w.program.group })).toContainText(w.program.connection);
      expect(await fits(page)).toBe(true);
      await programShot(page, info, locale, 'confirm-connection', false);
    });

    test('says why a program was refused, in words, and leaves it running', async ({ page }, info) => {
      await open(page, 'host=mac&maintenance=1&endProgram=1&endProgramRefused=1');
      const panel = page.locator(`section[aria-label="${w.title}"]`);
      await panel.getByRole('button', { name: w.program.button, exact: true }).click();
      await panel.getByRole('button', { name: w.program.now }).click();
      await expect(panel.getByRole('alert')).toContainText(w.program.refusal);
      await expect(panel.locator('.lab-machine-row')).toHaveCount(6);
      expect(await fits(page)).toBe(true);
      await programShot(page, info, locale, 'refused');
    });

    test('records ending a program in the history of the computer, in the reader\'s language', async ({ page }, info) => {
      await open(page, 'host=mac&maintenance=1&endProgram=1');
      await page.locator(`section[aria-label="${w.title}"]`).getByRole('button', { name: w.program.button, exact: true }).click();
      await page.getByRole('button', { name: w.program.now }).click();
      await expect(page.getByRole('status').filter({ hasText: w.program.result })).toBeVisible();
      await page.getByRole('button', { name: locale === 'zh' ? '维护' : 'Maintenance', exact: true }).click();
      const history = page.locator(`section[aria-label="${w.history}"]`);
      await expect(history.locator('.lab-setting-item').first()).toContainText(w.program.note);
      await expect(history.locator('.lab-setting-item').first()).toContainText(locale === 'zh' ? '结束程序' : 'End program');
      expect(await fits(page)).toBe(true);
      await programShot(page, info, locale, 'history');
    });

    test('says to update an older Controller that cannot end a program, and offers no button', async ({ page }) => {
      await open(page, 'host=mac&maintenance=1');
      const panel = page.locator(`section[aria-label="${w.title}"]`);
      await expect(panel).toContainText(w.program.update);
      await expect(panel.getByRole('button', { name: w.program.button, exact: true })).toHaveCount(0);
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
      await expect(page.locator('.lab-host-page')).not.toContainText(w.update);
      await expect(page.getByRole('heading', { name: w.processes, exact: true })).toHaveCount(1);
      await expect(page.getByRole('button', { name: w.refresh })).toHaveCount(0);
      await open(page, 'host=mac&tab=maintenance');
      await expect(page.locator('.lab-host-page')).toContainText(w.update);
      await expect(page.getByRole('button', { name: w.restart, exact: true })).toBeDisabled();
    });
  });
}
