// Component projects: webkit-desktop, webkit-mobile
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

// Computers by name and system (docs/current/agent-remote/components/computer-page.md, P19-P22): the owner renames a computer in place, two computers of
// one name are told apart by the end of their ids, and the list and the Host select say which system each runs. The `host-names` fixture has no Relay.
const SHOTS = '/tmp/host-names-shots';
const words = {
  en: { idle: 'idle', busy: 'busy', overloaded: 'overloaded', rename: 'Rename', save: 'Save', reset: "Use the computer's name", reported: 'Reported by the computer: homelab', failed: 'The name could not be saved. Try again.', invalid: 'Use 1 to 64 characters.' },
  zh: { idle: '空闲', busy: '繁忙', overloaded: '过载', rename: '重命名', save: '保存', reset: '使用电脑上报的名称', reported: '电脑上报的名称：homelab', failed: '没能保存名称，再试一次吧。', invalid: '请输入 1 到 64 个字符。' },
} as const;
const open = async (page: Page, query = '') => { await page.goto(`/e2e/fixtures/host-names.html?${query}`); await expect(page.locator('.lab-host-card').first()).toBeVisible(); };
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const row = (page: Page, id: string) => page.locator(`.lab-host-card[data-host-id="${id}"] .lab-host-open`);
async function shoot(page: Page, name: string, project: string, locale: string, fullPage = true) {
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/p1-${name}-${project}-${locale}.png`, fullPage });
}

for (const locale of ['en', 'zh'] as const) {
  test.describe(locale, () => {
    test.use({ locale: locale === 'zh' ? 'zh-CN' : 'en-US' });
    const w = words[locale];

    test('tells two computers of one name apart by the end of their ids and shows each one\'s system on its row', async ({ page }, info) => {
      await open(page);
      await expect(row(page, '0000-aaaa-a1b2')).toContainText('CPC-xanzh-FIB1W · a1b2');
      await expect(row(page, '0000-bbbb-c3d4')).toContainText('CPC-xanzh-FIB1W · c3d4');
      await expect(row(page, '0000-aaaa-a1b2')).toContainText('Windows 11 · x64');
      await expect(row(page, '0000-bbbb-c3d4')).toContainText('Windows 10');
      await expect(row(page, '0000-cccc-e5f6')).toContainText('Main Mac');
      await expect(row(page, '0000-cccc-e5f6')).not.toContainText('Main Mac · e5f6');
      await expect(row(page, '0000-cccc-e5f6')).toContainText('macOS 26 · arm64');
      await expect(row(page, '0000-dddd-0a0b')).toContainText('Ubuntu (WSL) · x64');
      await expect(row(page, '0000-eeee-0c0d')).toContainText('macOS · arm64');
      expect(await page.locator('.lab-host-grid').innerText()).not.toContain('darwin');
      for (const card of await page.locator('.lab-host-card').all()) expect((await card.innerText()).match(/Controller 0\.3\.29|0\.3\.29/g)?.length ?? 0).toBeLessThanOrEqual(1);
      expect(await fits(page)).toBe(true);
      await shoot(page, 'list', info.project.name, locale);
    });

    test('renames a computer in place, shows the name the computer reports, and goes back to it', async ({ page }, info) => {
      await open(page);
      await row(page, '0000-cccc-e5f6').click();
      const field = page.locator('.lab-host-page .lab-setting-section').first();
      await expect(field).toContainText('Main Mac');
      await expect(field).toContainText(w.reported);
      await field.getByRole('button', { name: w.rename }).click();
      const input = page.getByRole('textbox').first();
      await expect(input).toBeFocused();
      await shoot(page, 'rename-editing', info.project.name, locale, false);
      await input.fill('  Office   Mac  ');
      await input.press('Enter');
      await expect(page.locator('.lab-host-page-head h2')).toHaveText('Office Mac');
      await expect(field).toContainText(w.reported);
      await shoot(page, 'rename-saved', info.project.name, locale, false);
      await field.getByRole('button', { name: w.reset }).click();
      await expect(page.locator('.lab-host-page-head h2')).toHaveText('homelab');
      await expect(field).not.toContainText(w.reported);
      expect(await fits(page)).toBe(true);
    });

    test('Escape leaves the name alone, an empty name is refused on the spot, and a failed save says so and keeps the field open', async ({ page }, info) => {
      await open(page, 'fail=1');
      await row(page, '0000-dddd-0a0b').click();
      const field = page.locator('.lab-host-page .lab-setting-section').first();
      await field.getByRole('button', { name: w.rename }).click();
      await page.getByRole('textbox').first().fill('Changed');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('textbox')).toHaveCount(0);
      await expect(page.locator('.lab-host-page-head h2')).toHaveText('office-wsl2');
      await field.getByRole('button', { name: w.rename }).click();
      await page.getByRole('textbox').first().fill('   ');
      await page.keyboard.press('Enter');
      await expect(field.getByRole('alert')).toHaveText(w.invalid);
      await page.getByRole('textbox').first().fill('Basement');
      await page.keyboard.press('Enter');
      await expect(field.getByRole('alert')).toHaveText(w.failed);
      await expect(page.getByRole('textbox')).toHaveCount(1);
      await shoot(page, 'rename-failed', info.project.name, locale, false);
    });

    test('gives a recipient the name with no way to rename it', async ({ page }) => {
      await open(page);
      await row(page, '0000-eeee-0c0d').click();
      await expect(page.locator('.lab-host-page-head h2')).toHaveText('Lent server');
      await expect(page.getByRole('button', { name: w.rename })).toHaveCount(0);
    });

    test('the Host select says the name, the end of the id for equal names, and the system', async ({ page }, info) => {
      await page.goto('/e2e/fixtures/host-names.html?view=picker');
      const options = page.locator('#remote-host option');
      await expect(options.nth(0)).toContainText('CPC-xanzh-FIB1W · a1b2');
      await expect(options.nth(0)).toContainText('Windows 11');
      await expect(options.nth(2)).toContainText('Main Mac');
      await expect(options.nth(2)).toContainText('macOS 26');
      await expect(options.nth(3)).toContainText('Ubuntu (WSL)');
      await shoot(page, 'picker', info.project.name, locale);
    });

    test('the Host select marks how much room each online computer has, marks an overloaded one as a warning and still lets it be chosen', async ({ page }, info) => {
      await page.goto('/e2e/fixtures/host-names.html?view=picker');
      const options = page.locator('#remote-host option');
      await expect(options.nth(0)).toContainText(w.idle);
      await expect(options.nth(2)).toContainText(w.busy);
      await expect(options.nth(3)).toContainText(w.overloaded);
      await expect(options.nth(3)).toHaveAttribute('data-load', 'overloaded');
      await expect(options.nth(1)).not.toContainText(w.idle);
      await expect(options.nth(4)).not.toContainText(w.idle);
      await expect(options.nth(3)).toBeEnabled();
      await page.locator('#remote-host').selectOption({ index: 3 });
      await expect(page.locator('#remote-host')).toHaveValue('0000-dddd-0a0b');
      await shoot(page, 'picker-load', info.project.name, locale);
    });
  });
}
