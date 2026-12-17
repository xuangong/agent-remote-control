// Component projects: webkit-desktop, webkit-mobile
import { expect, test, type Page } from '@playwright/test';

// The model for background work (component `background-model`): Settings > Unattended work has one row per provider with the cost of a reference run on each
// option, and the bot's Routines tab has one select for the review and the triage that defaults to the account's setting. A provider with nothing priced
// shows its warning, on the settings row and on the routine row; each run names the model it used and why. English and Chinese, at any width without
// sideways scroll.
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1
  && [...document.querySelectorAll('.lab-setting-row, .lab-setting-notice, .lab-routines-list li, .lab-setting-control select')].every(node => node.getBoundingClientRect().right <= innerWidth + 1));
const actions = (page: Page) => page.evaluate(() => (window as unknown as { routineActions: unknown[] }).routineActions);
const changes = (page: Page) => page.evaluate(() => (window as unknown as { detailsChanges: unknown[] }).detailsChanges);
const shot = async (page: Page, name: string, isMobile: boolean | undefined, locale: string, fullPage = true) => {
  if (test.info().project.use.browserName === 'webkit') return;
  await page.screenshot({ path: test.info().outputPath(`${name}-${isMobile ? 'phone' : 'desktop'}-${locale.startsWith('zh') ? 'zh' : 'en'}.png`), fullPage });
};

for (const locale of ['en-US', 'zh-CN'] as const) {
  const zh = locale === 'zh-CN';
  test.describe(locale, () => {
    test.use({ locale });

    test('the settings list one row per provider with the cost of each option, the stale choice and the missing price', async ({ page, isMobile }) => {
      await page.goto('/e2e/fixtures/routines.html?settings');
      const section = page.getByRole('region', { name: zh ? '后台工作使用的模型' : 'Model for background work' });
      await expect(section).toBeVisible();
      const row = (provider: string) => section.locator(`[data-provider="${provider}"]`);
      await expect(section.locator('[data-provider] strong')).toHaveText(['Claude Code', 'Codex', 'Copilot', 'OpenCode', 'pi']);
      const codex = row('codex').getByRole('combobox');
      await expect(codex.locator('option')).toHaveText([zh ? '自动（最便宜的有价格模型）' : 'Automatic (cheapest priced)', 'gpt-5.1-codex · ≈ $0.045', 'gpt-5.1-codex-mini · ≈ $0.009', `gpt-5.1-codex-max · ${zh ? '无价格' : 'no price'}`]);
      await expect(codex).toHaveValue('');
      await expect(row('claude-code').getByRole('combobox')).toHaveValue('claude-haiku-4-5');
      await expect(row('opencode').getByRole('combobox')).toHaveValue('opencode/retired');
      await expect(row('opencode')).toContainText(zh ? '已不在 OpenCode 的列表中' : 'no longer listed for OpenCode');
      await expect(row('pi')).toContainText(zh ? 'pi 没有带价格的轻量模型。任务检查会跳过，回顾和事件例行任务使用助手自己的模型。请添加价格或选择一个模型。' : 'No priced light model for pi. Triage skips this check. Reviews and event routines use the assistant\'s own model. Add a price or choose a model.');
      await expect(row('codex').locator('.lab-setting-notice')).toHaveCount(0);
      expect(await fits(page)).toBe(true);
      await shot(page, 'unattended-background-model', isMobile, locale);
      await codex.selectOption('gpt-5.1-codex');
      await expect.poll(() => actions(page)).toEqual([{ action: 'set_unattended', patch: { backgroundModels: { codex: 'gpt-5.1-codex' } } }]);
    });

    test('the bot\'s Routines tab sets one model for the review and the triage and defaults to the account setting', async ({ page, isMobile }) => {
      await page.goto(`/e2e/fixtures/bot-details.html?tab=routines&${isMobile ? 'surface=sheet&' : ''}`);
      const root = isMobile ? page.locator('dialog.orchard-sheet[open]') : page.locator('aside.lab-assistant-details');
      const select = root.getByLabel(zh ? '后台工作使用的模型' : 'Model for background work');
      await expect(select).toHaveValue('');
      await expect(select.locator('option')).toHaveText([zh ? '使用账户设置（claude-haiku-4-5）' : 'Use the account setting (claude-haiku-4-5)', 'Haiku · ≈ $0.025', 'Sonnet · ≈ $0.075']);
      await expect(root).toContainText(zh ? '自己指定了模型的例行任务保持不变' : 'Routines that name their own model keep it');
      await expect(root.locator('[data-background-warning]')).toHaveCount(0);
      expect(await fits(page)).toBe(true);
      await select.selectOption('claude-sonnet-4-5');
      await expect(select).toHaveValue('claude-sonnet-4-5');
      await select.selectOption('');
      expect(await changes(page)).toEqual(expect.arrayContaining([{ reviewModel: 'claude-sonnet-4-5' }, { reviewModel: '' }]));
      await shot(page, 'bot-routines-background-model', isMobile, locale, false);
    });

    test('a separate review model can be cleared without changing the bot setting', async ({ page, isMobile }) => {
      await page.goto(`/e2e/fixtures/bot-details.html?tab=routines&explicitReview&${isMobile ? 'surface=sheet&' : ''}`);
      const clear = page.getByRole('button', { name: zh ? '改用后台工作模型' : 'Use background model', exact: true });
      await expect(page.getByText(zh ? '自我回顾已单独指定模型（claude-sonnet-4-5）' : 'Self-review uses its own model (claude-sonnet-4-5)')).toBeVisible();
      await clear.click();
      await expect(clear).toHaveCount(0);
      expect(await changes(page)).toEqual([{ clearReview: true }]);
    });

    test('warns on the self-review card and the work routine row when nothing priced can be chosen', async ({ page, isMobile }) => {
      await page.goto(`/e2e/fixtures/bot-details.html?tab=routines&unpriced=1&${isMobile ? 'surface=sheet&' : ''}`);
      const root = isMobile ? page.locator('dialog.orchard-sheet[open]') : page.locator('aside.lab-assistant-details');
      const words = zh ? '没有带价格的轻量模型' : 'No priced light model for Claude Code';
      await expect(root.getByText(words).first()).toBeVisible();
      await expect(root.getByText(words).first()).toContainText(zh ? 'Model A' : 'Reviews and event routines use Model A. Add a price or choose a model.');
      expect(await fits(page)).toBe(true);
      await root.getByText(words).first().scrollIntoViewIfNeeded();
      await shot(page, 'bot-routines-no-priced', isMobile, locale, false);
      await root.getByLabel(zh ? '后台工作使用的模型' : 'Model for background work').selectOption('claude-sonnet-4-5');
      await expect(root.getByText(words)).toHaveCount(0);
    });

    test('shows the same warning on the work routine row, and not on a routine that names its own model', async ({ page, isMobile }) => {
      await page.goto('/e2e/fixtures/routines.html?warning=1');
      const main = page.getByRole('main', { name: 'Routines' });
      const words = zh ? 'pi 没有带价格的轻量模型。任务检查会跳过，回顾和事件例行任务使用助手自己的模型。请添加价格或选择一个模型。' : 'No priced light model for pi. Triage skips this check. Reviews and event routines use the assistant\'s own model. Add a price or choose a model.';
      await expect(main.locator('li[data-routine="work"] [data-background-warning]')).toHaveText(words);
      await expect(main.locator('li[data-routine="Morning check"] [data-background-warning]')).toHaveCount(0);
      await expect(main.locator('li[data-routine="Deploy failed"] [data-background-warning]')).toHaveText(words);
      expect(await fits(page)).toBe(true);
      await shot(page, 'routines-no-priced', isMobile, locale);
    });

    test('each run row names its model and why, and what was skipped', async ({ page, isMobile }) => {
      await page.goto('/e2e/fixtures/routines.html');
      const row = page.getByRole('main').locator('li[data-routine="work"]');
      await row.getByRole('button', { name: /^(More actions|“.*”的更多操作)/ }).click();
      await page.getByRole('menuitem', { name: zh ? '历史' : 'History', exact: true }).click();
      const history = row.locator('.lab-routine-history');
      await expect(history).toContainText(zh ? 'claude-haiku-4-5（最便宜的有价格模型）' : 'claude-haiku-4-5 (cheapest priced)');
      await expect(history).toContainText(zh ? 'claude-haiku-4-5（账户设置）' : 'claude-haiku-4-5 (account setting)');
      await expect(history).toContainText(zh ? '机器人设置的模型已不在列表中' : 'bot model not listed');
      expect(await fits(page)).toBe(true);
      await row.scrollIntoViewIfNeeded();
      await shot(page, 'routine-run-model', isMobile, locale, false);
    });
  });
}
