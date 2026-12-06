// Component projects: webkit-desktop, webkit-mobile
import { mkdirSync } from 'node:fs';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

// The useful children only: the timeline fold of a bot's session and the subagents nested under the bot in the sidebar show those that
// need the person, work or ended within half an hour, the most recent first; the heading names what those do, and the rest wait behind a
// closed "Earlier N" that opens to a search by title. English and Chinese, desktop and phone, Chromium and WebKit.

const SHOTS = '/tmp/subagent-list-shots';
mkdirSync(SHOTS, { recursive: true });
const url = '/e2e/fixtures/assistant-conversation.html?layout=bot&mode=bot&subagents=1&oldsubagents=1&children=many&pending=none';
const shot = (page: Page, info: TestInfo, locale: string, name: string) => page.screenshot({ path: `${SHOTS}/${info.project.name}-${locale}-${name}.png` });

const words = {
  'en-US': { fold: 'Session subagents', heading: ['2 working', '1 need you', '2 ended recently'], earlier: 'Earlier 41', search: 'Search by title', query: 'release',
    found: 'Fix the release script', first: ['Run the full test suite in the background', 'Review the sidebar change', 'Ask before deleting the old branch', 'Check the release checklist', 'Collect the screenshots'],
    nest: ['Explore the notes folder', 'Check the release checklist', 'Audit the logs'], nestEarlier: 'Earlier 2', nestOld: ['Index the docs', 'Upgrade the dependencies'], chief: 'Chief' },
  'zh-CN': { fold: '这段会话的子助手', heading: ['2 个在工作', '1 个等你处理', '2 个刚结束'], earlier: '更早的 41 个', search: '按标题搜索', query: '发布',
    found: '修复发布脚本', first: ['后台跑完整测试', '审查侧栏改动', '要不要删掉旧分支', '核对发布清单', '整理截图'],
    nest: ['看看 notes 文件夹', '核对发布清单', '检查日志'], nestEarlier: '更早的 2 个', nestOld: ['整理文档索引', '升级依赖'], chief: '团团' },
} as const;

for (const locale of ['en-US', 'zh-CN'] as const) test.describe(locale, () => {
  test.use({ locale });
  const w = words[locale];

  test('the timeline fold shows the useful subagents, newest first, and the older ones behind a searchable Earlier', async ({ page }, info) => {
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.locator(`[data-bot-place='["notes","chief"]']`).first().click();
    const fold = page.locator('details.agent-child-sessions');
    await expect(fold).toHaveCount(1);
    const summary = fold.locator('summary');
    for (const part of w.heading) await expect(summary).toContainText(part);
    await expect(summary).not.toContainText('45');
    await summary.click();
    const rows = fold.locator(':scope > ul > li > .agent-child-branch-row [data-child-session-id] .agent-child-title .agent-session-title');
    await expect(rows).toHaveText([...w.first]);
    const earlier = fold.locator('.agent-child-earlier .orchard-disclosure-button');
    await expect(earlier).toHaveText(w.earlier);
    await expect(earlier).toHaveAttribute('aria-expanded', 'false');
    await expect(fold.locator('.agent-child-earlier [data-child-session-id]')).toHaveCount(0);
    await summary.scrollIntoViewIfNeeded();
    await shot(page, info, locale, 'fold');
    await earlier.click();
    await expect(fold.locator('.agent-child-earlier [data-child-session-id]')).toHaveCount(41);
    const search = fold.getByRole('searchbox', { name: w.search });
    await search.fill(w.query);
    await expect(fold.locator('.agent-child-earlier [data-child-session-id] .agent-session-title')).toHaveText([w.found]);
    // The rows and the search box stay inside the column.
    const box = (await fold.boundingBox())!, field = (await search.boundingBox())!;
    expect(field.x + field.width).toBeLessThanOrEqual(box.x + box.width + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await search.scrollIntoViewIfNeeded();
    await shot(page, info, locale, 'fold-earlier-search');
    expect(errors).toEqual([]);
  });

  test('the sidebar nest under a bot shows its useful subagents and keeps the older ones behind a searchable Earlier', async ({ page }, info) => {
    await page.goto(url);
    const branch = page.locator('[data-subagents-of="chief"]');
    const shown = branch.locator('.lab-subagents-body > .lab-subagents .lab-subagent-title');
    await expect(shown).toHaveText([...w.nest]);
    await expect(branch.locator('.lab-subagent-count')).toHaveText('3');
    const earlier = branch.locator('.lab-subagents-earlier .orchard-disclosure-button');
    await expect(earlier).toHaveText(w.nestEarlier);
    await shot(page, info, locale, 'nest');
    await earlier.click();
    await expect(branch.locator('.lab-subagents-earlier .lab-subagent-title')).toHaveText([...w.nestOld]);
    await branch.getByRole('searchbox', { name: w.search }).fill(w.nestOld[1].slice(0, 4));
    await expect(branch.locator('.lab-subagents-earlier .lab-subagent-title')).toHaveText([w.nestOld[1]]);
    const row = (await branch.boundingBox())!;
    const field = (await branch.getByRole('searchbox', { name: w.search }).boundingBox())!;
    expect(field.x + field.width).toBeLessThanOrEqual(row.x + row.width + 1);
    await shot(page, info, locale, 'nest-earlier-search');
  });
});
