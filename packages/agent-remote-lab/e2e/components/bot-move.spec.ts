// Component projects: webkit-desktop, orchard-phone-webkit
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

// Moving a bot to another computer (`bot-migration.md`, M18, M19 and M24): a bot's details hold "Move to another computer…" in their Computer
// section; the dialog picks the computer, the agent and the folder, lists the checks and the target folder's checklist, and follows the move; a
// check that fails keeps Move closed and says why, also a target folder of another repository; the Relay's refusal is worded by its code; the
// bot's own proposal opens the dialog on the computer it proposed. English and Chinese, desktop and phone, Chromium and WebKit.
const SHOTS = '/tmp/bot-move-shots';
mkdirSync(SHOTS, { recursive: true });
const words = {
  'en-US': { open: 'Move to another computer…', title: 'Move Atlas to another computer', move: 'Move', close: 'Done', checks: ['Build server is connected', 'Build server offers Codex', 'Atlas is not in the middle of a turn or waiting for you', 'Atlas has not moved in the last hour'],
    waiting: /^Waiting for Atlas to reach a checkpoint/, moved: 'Atlas moved to Build server.', working: 'The bot is in the middle of a turn; move it once the turn ends.', overloaded: 'That computer is overloaded (little free memory or a busy CPU).',
    proposal: 'Atlas proposes moving to Build server: Mac mini has been overloaded for an hour; the build server is idle.', review: 'Review the move', agent: 'Agent',
    ready: [['true', 'The folder exists on Build server and may be opened'], ['true', 'It is a git repository'], ['true', 'It is the same repository as Atlas\'s folder'],
      ['pending', 'Checked once Atlas pushes its branch and reports ready.'], ['true', 'It has no local changes']],
    other: [['true', 'The folder exists on Build server and may be opened'], ['true', 'It is a git repository'], ['false', 'The folder on Build server is not the same repository as Atlas\'s.'],
      ['skipped', 'Build server can reach the branch Atlas pushes'], ['warn', 'It has 3 local changes; Atlas will find them there.']], notReady: 'The folder on that computer is not ready for the move.' },
  'zh-CN': { open: '迁移到另一台电脑…', title: '把 Atlas 迁移到另一台电脑', move: '迁移', close: '完成', checks: ['Build server 已连接', 'Build server 提供 Codex', 'Atlas 没有正在进行的回合，也没有在等你', 'Atlas 在过去一小时内没有迁移过'],
    waiting: /^正在等待 Atlas 到达检查点/, moved: 'Atlas 已迁移到 Build server。', working: '助手正在进行一个回合；等这个回合结束再迁移。', overloaded: '那台电脑负载过高（空闲内存少或 CPU 很忙）。',
    proposal: 'Atlas 建议迁移到 Build server：Mac mini has been overloaded for an hour; the build server is idle.', review: '查看这次迁移', agent: '智能体',
    ready: [['true', '这个文件夹在 Build server 上存在，并且允许打开'], ['true', '它是 git 仓库'], ['true', '它和 Atlas 的文件夹是同一个仓库'], ['pending', '等 Atlas 推送分支并报告就绪后再检查。'], ['true', '它没有本地改动']],
    other: [['true', '这个文件夹在 Build server 上存在，并且允许打开'], ['true', '它是 git 仓库'], ['false', '目标仓库和源仓库不是同一个。'], ['skipped', 'Build server 访问得到 Atlas 推送的分支'],
      ['warn', '它有 3 处本地改动；Atlas 会在那里看到它们。']], notReady: '那台电脑上的文件夹还不能迁移。' },
} as const;
const dialog = (page: Page) => page.locator('dialog.orchard-dialog[open]');
const readyItems = (page: Page) => dialog(page).locator('.lab-move-ready li').evaluateAll(items => items.map(item => [item.getAttribute('data-ok'), item.textContent!.slice(1)]));
const starts = (page: Page) => page.evaluate(() => (window as unknown as { moveStarts: unknown[] }).moveStarts);
const fits = (page: Page) => page.evaluate(() => {
  const box = document.querySelector('dialog.orchard-dialog[open]')!.getBoundingClientRect();
  return document.documentElement.scrollWidth <= innerWidth + 1 && box.left >= -1 && box.right <= innerWidth + 1;
});

for (const locale of ['en-US', 'zh-CN'] as const) test.describe(locale, () => {
  test.use({ locale });
  const w = words[locale];
  const shot = (page: Page, name: string, info: { project: { name: string } }) => page.screenshot({ path: `${SHOTS}/${name}-${locale}-${info.project.name}.png` });

  test('moves a bot: picks the computer, the agent and the folder, lists the checks, and follows the move to its end', async ({ page }, info) => {
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto('/e2e/fixtures/bot-move.html?state=idle');
    await page.getByRole('button', { name: w.open, exact: true }).click();
    await expect(dialog(page).getByRole('heading', { name: w.title })).toBeVisible();
    await dialog(page).getByLabel(w.agent, { exact: true }).selectOption('codex');
    await expect(dialog(page).locator('.lab-move-checks li[data-ok="true"]')).toHaveText(w.checks.map(text => new RegExp(`${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)));
    // The folder there is checked on the target computer once the target stops changing.
    await expect.poll(() => readyItems(page)).toEqual(w.ready);
    expect(await fits(page)).toBe(true);
    await shot(page, 'dialog', info);
    await dialog(page).getByRole('button', { name: w.move, exact: true }).click();
    await expect(dialog(page).locator('.lab-move-phase')).toHaveText(w.waiting);
    expect(await starts(page)).toEqual([{ hostId: 'linux', providerId: 'codex', cwd: '/Users/me/projects/parser' }]);
    // The open dialog reads the move again until it ends.
    await expect(dialog(page).locator('.lab-move-phase')).toHaveText(w.moved, { timeout: 10_000 });
    await shot(page, 'moved', info);
    await dialog(page).getByRole('button', { name: w.close, exact: true }).click();
    await expect(dialog(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('keeps Move closed while the bot is in a turn, and says why', async ({ page }) => {
    await page.goto('/e2e/fixtures/bot-move.html?state=working');
    await page.getByRole('button', { name: w.open, exact: true }).click();
    await expect(dialog(page).locator('.lab-move-refusal')).toHaveText(w.working);
    await expect(dialog(page).getByRole('button', { name: w.move, exact: true })).toBeDisabled();
    expect(await starts(page)).toEqual([]);
  });

  test('keeps Move closed while the folder there is another repository, and lists why', async ({ page }, info) => {
    await page.goto('/e2e/fixtures/bot-move.html?state=other');
    await page.getByRole('button', { name: w.open, exact: true }).click();
    await expect.poll(() => readyItems(page)).toEqual(w.other);
    await expect(dialog(page).locator('.lab-move-refusal')).toHaveText(w.notReady);
    await expect(dialog(page).getByRole('button', { name: w.move, exact: true })).toBeDisabled();
    expect(await fits(page)).toBe(true);
    await shot(page, 'not-ready', info);
    expect(await starts(page)).toEqual([]);
  });

  test('words the Relay\'s refusal and leaves the form usable', async ({ page }, info) => {
    await page.goto('/e2e/fixtures/bot-move.html?state=refused');
    await page.getByRole('button', { name: w.open, exact: true }).click();
    await dialog(page).getByRole('button', { name: w.move, exact: true }).click();
    await expect(dialog(page).locator('.orchard-notice[data-tone="danger"]')).toHaveText(w.overloaded);
    await expect(dialog(page).getByRole('button', { name: w.move, exact: true })).toBeEnabled();
    await shot(page, 'refused', info);
  });

  test('shows the bot\'s proposal and opens the move to the computer it proposed', async ({ page }, info) => {
    await page.goto('/e2e/fixtures/bot-move.html?state=proposal');
    await expect(page.locator('.lab-move-proposal')).toContainText(w.proposal);
    await shot(page, 'proposal', info);
    await page.getByRole('button', { name: w.review, exact: true }).click();
    await expect(dialog(page).locator('select').first()).toHaveValue('linux');
    await expect(dialog(page).getByLabel(w.agent, { exact: true })).toHaveValue('codex');
    await expect(dialog(page).locator('input')).toHaveValue('/srv/repos/parser');
    expect(await fits(page)).toBe(true);
  });
});
