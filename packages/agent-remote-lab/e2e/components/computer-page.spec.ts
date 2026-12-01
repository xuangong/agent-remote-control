// Component projects: webkit-desktop, orchard-phone-webkit
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

// A computer's page in Settings > Computers (docs/current/agent-remote/components/computer-page.md, P2-P4, P9): four tabs under a header, the tab kept in the
// address, an offline computer's last report from this device, in English and Chinese. The Workbench's Settings page runs over in-memory services (the
// `settings-page` fixture): `host=mac` is online, `host=laptop` is offline with a report recorded on this device. Set HOST_PAGE_SHOTS=<directory> to save a
// screenshot of every tab (the verification used /tmp/host-page-shots).
const shots = process.env.HOST_PAGE_SHOTS;
const words = {
  en: { tabs: ['Overview', 'Coding agents', 'Connections', 'Maintenance'], environment: 'Runtime environment', offline: /^Offline\. Showing the last report from .*2026.*\. Updates when it reports again\.$/,
    recorded: /Recorded .*2026/, agents: 'Agent providers', security: 'Keys and access', updates: 'Controller updates', sessions: '6 sessions' },
  zh: { tabs: ['概览', '编程助手', '连接', '维护'], environment: '运行环境', offline: /^离线。显示 .*2026.* 的最后一次报告，它重新上报后会更新。$/,
    recorded: /2026.* 记录/, agents: 'Agent 提供方', security: '密钥与访问', updates: 'Controller 更新', sessions: '6 个会话' },
} as const;
const tabIds = ['overview', 'agents', 'connections', 'maintenance'] as const;
const open = async (page: Page, query: string) => { await page.goto(`/e2e/fixtures/settings-page.html?${query}`); await expect(page.locator('.lab-host-page')).toBeVisible(); };
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
async function shoot(page: Page, name: string, project: string, locale: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: `${shots}/${name}-${project}-${locale}.png`, fullPage: true });
}

for (const locale of ['en', 'zh'] as const) {
  test.describe(locale, () => {
    test.use({ locale: locale === 'zh' ? 'zh-CN' : 'en-US' });
    const w = words[locale];

    test('shows four tabs under the computer\'s name and state, and opens on Overview with its resources and runtime environment', async ({ page }, info) => {
      await open(page, 'host=mac');
      await expect(page.locator('.lab-host-page-head h2')).toHaveText('Studio Mac');
      await expect(page.locator('.lab-host-tabs button')).toHaveText(w.tabs);
      await expect(page.locator('.lab-host-tabs button[aria-pressed="true"]')).toHaveText(w.tabs[0]);
      await expect(page.locator('.lab-host-page .lab-host-sessions')).toContainText(w.sessions);
      await expect(page.locator('.lab-host-resource [role="meter"]').first()).toBeVisible();
      await expect(page.locator('.lab-host-processes')).toBeVisible();
      const environment = page.locator('.lab-host-environment-card');
      await expect(environment.locator('h3')).toHaveText(w.environment);
      await expect(environment).toContainText('Apple M4 Pro');
      await expect(environment).toContainText('v22.12.0');
      expect(await fits(page)).toBe(true);
      await shoot(page, 'overview', info.project.name, locale);
    });

    for (const [index, tab] of tabIds.slice(1).entries()) {
      test(`the ${tab} tab holds its own settings and none of the others'`, async ({ page }, info) => {
        await open(page, `host=mac&tab=${tab}`);
        await expect(page.locator('.lab-host-page')).toHaveAttribute('data-tab', tab);
        await expect(page.locator('.lab-host-tabs button[aria-pressed="true"]')).toHaveText(w.tabs[index + 1]!);
        const text = (await page.locator('.lab-host-page').textContent()) ?? '';
        const here = { agents: w.agents, connections: w.security, maintenance: w.updates }[tab]!;
        expect(text).toContain(here);
        for (const [other, label] of [['agents', w.agents], ['connections', w.security], ['maintenance', w.updates]] as const) if (other !== tab) expect(text).not.toContain(label);
        expect(text).not.toContain(w.environment);
        expect(await fits(page)).toBe(true);
        await shoot(page, tab, info.project.name, locale);
      });
    }

    test('the coding agents tab says each agent\'s state, with a switch, and the program that runs behind one disclosure', async ({ page }) => {
      await open(page, 'host=mac&tab=agents');
      const claude = page.locator('.lab-host-provider[data-provider="claude"]'), codex = page.locator('.lab-host-provider[data-provider="codex"]');
      await expect(claude).toHaveAttribute('data-state', 'enabled');
      await expect(codex).toHaveAttribute('data-state', 'unavailable');
      await expect(claude.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
      await expect(claude).not.toContainText('/usr/local/bin/claude');
      await claude.locator('.orchard-disclosure-button').click();
      await expect(claude).toContainText('/usr/local/bin/claude');
    });

    test('keeps the tab in the address: a tab is written, Overview is not, and a reload lands on the same tab', async ({ page }) => {
      await open(page, 'host=mac');
      const tabs = page.locator('.lab-host-tabs');
      const at = () => new URL(page.url()).searchParams;
      expect(at().get('computerTab')).toBeNull();
      await tabs.getByRole('button', { name: w.tabs[2], exact: true }).click();
      expect(at().get('computer')).toBe('mac');
      expect(at().get('computerTab')).toBe('connections');
      await page.reload();
      await expect(page.locator('.lab-host-page')).toHaveAttribute('data-tab', 'connections');
      await tabs.getByRole('button', { name: w.tabs[0], exact: true }).click();
      expect(at().get('computerTab')).toBeNull();
      expect(at().get('computer')).toBe('mac');
    });

    test('shows an offline computer\'s last report, marked as recorded, and nothing to change', async ({ page }, info) => {
      await open(page, 'host=laptop');
      await expect(page.locator('.lab-host-offline')).toHaveText(w.offline);
      await expect(page.locator('.lab-host-page .lab-host-sessions')).toContainText(w.sessions);
      const cards = page.locator('.lab-host-resource');
      expect(await cards.count()).toBeGreaterThan(0);
      for (const card of await cards.all()) await expect(card).toContainText(w.recorded);
      await expect(page.locator('.lab-host-environment-card')).toContainText('Apple M4 Pro');
      await shoot(page, 'offline-overview', info.project.name, locale);
      await page.locator('.lab-host-tabs').getByRole('button', { name: w.tabs[1], exact: true }).click();
      await expect(page.locator('.lab-host-offline')).toBeVisible();
      await expect(page.locator('.lab-host-provider[data-provider="claude"]')).toBeVisible();
      for (const toggle of await page.locator('.lab-host-provider').getByRole('switch').all()) await expect(toggle).toBeDisabled();
      expect(await fits(page)).toBe(true);
      await shoot(page, 'offline-agents', info.project.name, locale);
    });
  });
}

test('the header stays in view while a tab scrolls, as long as the tabs fit beside each other', async ({ page }) => {
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 360 });
  await open(page, 'host=mac&tab=connections');
  const head = page.locator('.lab-host-page-head');
  const stacked = await page.locator('.lab-host-tabs').evaluate(node => node.hasAttribute('data-stacked'));
  await page.evaluate(() => window.scrollTo(0, 400));
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(100);
  const top = await head.evaluate(node => Math.round(node.getBoundingClientRect().top));
  // Stacked tabs (a phone) would cover a third of the screen, so that header goes with the page.
  if (stacked) expect(top).toBeLessThan(0); else expect(top).toBe(0);
});
