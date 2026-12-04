// Component projects: webkit-desktop, webkit-mobile
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

// Where a conversation runs: "Runs on" in a bot's details (Setup), in a work session's details and in the ⋯ menu of a session heading, with the
// computer's system and a link to its page, and the computer named in the notice of a session that failed to open. Two computers share a name,
// so the one shown carries the last four characters of its id.
const SHOTS = '/tmp/host-names-shots';
mkdirSync(SHOTS, { recursive: true });
const opened = (page: Page) => page.evaluate(() => (window as unknown as { openedComputers: string[] }).openedComputers);
const words = {
  en: { runsOn: 'Runs on', mac: 'Mac mini · macOS 26', twin: 'CPC-xanzh-FIB1W · e5f6 · Ubuntu (WSL)', line: 'Runs on:', notice: "Claude on Mac mini stopped answering. Try again; if it keeps happening, handle it on the computer's page (restart its Controller or end the stuck process)." },
  zh: { runsOn: '运行在', mac: 'Mac mini · macOS 26', twin: 'CPC-xanzh-FIB1W · e5f6 · Ubuntu (WSL)', line: '运行在：', notice: 'Mac mini 上的 Claude 没有响应。可以重试；如果一直这样，在电脑页面里处理（重启 Controller 或结束卡住的进程）。' },
} as const;

for (const [locale, say] of Object.entries(words) as Array<[keyof typeof words, typeof words.en]>) {
  test.describe(`in ${locale}`, () => {
    test.use({ locale: locale === 'zh' ? 'zh-CN' : 'en-US' });
    const shot = (page: Page, name: string, info: { project: { name: string } }) => page.screenshot({ path: `${SHOTS}/p2-${name}-${locale}-${info.project.name}.png` });

    test('a bot\'s details say which computer it runs on, with its system, and the name opens that computer\'s page', async ({ page }, info) => {
      await page.goto('/e2e/fixtures/host-runs-on.html?view=bot');
      const details = page.locator('aside.lab-assistant-details, dialog.orchard-sheet[open]').first();
      await expect(details.getByText(say.runsOn, { exact: true })).toBeVisible();
      await expect(details).toContainText(say.mac);
      const link = details.getByRole('button', { name: /Mac mini/ });
      await expect(link).toBeVisible();
      await link.click();
      expect(await opened(page)).toEqual(['aaaaaaaa-0000-4000-8000-00000000a1b2']);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await shot(page, 'bot-details', info);
    });

    test('a work session\'s and a subagent\'s details say it, and tell two computers of one name apart', async ({ page }, info) => {
      for (const view of ['work', 'subagent']) {
        await page.goto(`/e2e/fixtures/host-runs-on.html?view=${view}`);
        const line = page.locator('[data-runs-on]');
        await expect(line).toHaveText(say.twin);
        await expect(page.getByText(say.runsOn, { exact: true })).toBeVisible();
        await line.getByRole('button').click();
        expect(await opened(page)).toEqual(['cccccccc-0000-4000-8000-00000000e5f6']);
        if (view === 'work') await shot(page, 'work-session', info);
      }
    });

    test('the heading menu of a session says where it runs', async ({ page }, info) => {
      await page.goto('/e2e/fixtures/host-runs-on.html?view=menu');
      await page.locator('.lab-session-heading-actions-trigger').click();
      const line = page.locator('[data-runs-on]');
      await expect(line).toHaveText(`${say.line} ${say.mac}`);
      await shot(page, 'heading-menu', info);
      await line.getByRole('button').click();
      expect(await opened(page)).toEqual(['aaaaaaaa-0000-4000-8000-00000000a1b2']);
    });

    test('the notice of a session that failed to open names the computer', async ({ page }, info) => {
      await page.goto('/e2e/fixtures/host-runs-on.html?view=notice');
      await expect(page.getByRole('alert')).toHaveText(say.notice);
      await expect(page.getByRole('alert')).not.toContainText(/Controller log|Controller 日志|Check the/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await shot(page, 'error-notice', info);
    });
  });
}
