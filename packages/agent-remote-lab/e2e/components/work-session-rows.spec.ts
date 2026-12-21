// Component projects: webkit-desktop, orchard-phone-webkit
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { englishWords } from './english-words.js';

// A bot's work sessions (the sub-sessions it started) in Chats: nested under their bot in a list of their own beside its subagents,
// with a Work session tag and a state, drawn apart from staff bots and from subagents, collapsible and dismissible; opening one shows
// its conversation, which takes input, and details that are the work session's own; and the cleanup of sub-sessions saved as bots
// lists them and asks first. Run in English and Chinese, on a desktop and a phone.

const phone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 430;
const url = (query = '') => `/e2e/fixtures/assistant-conversation.html?layout=bot&mode=bot&groups=1&team=1&subagents=1&worksessions=1${query}`;
const shot = (page: Page, info: TestInfo, locale: string, name: string) => page.screenshot({ path: `/tmp/subsession-shots/${info.project.name}-${locale}-${name}.png` });
const group = (page: Page, title: string) => page.locator('.lab-chat-group').filter({ has: page.locator('.lab-chat-group-title', { hasText: new RegExp(`^\\s*${title}\\s*$`) }) });
const sheet = (page: Page) => page.locator('dialog[open]');

const words = {
  'en-US': { group: 'Notes', research: 'Research', chief: 'Chief', states: ['Working', 'Waiting for you'], titles: ['Build the status board', 'Write the release notes'], tag: 'Work session', subagentTag: 'Subagent',
    hide: 'Hide work sessions of Chief', show: 'Show work sessions of Chief', dismiss: 'Dismiss Write the release notes', heading: 'Work sessions of Chief',
    cleanup: 'Subagents and work sessions saved as assistants (2)', clean: 'Clean up…', confirmTitle: 'Clean up 2 sessions?', confirm: 'Clean up', parentOf: 'Work session of Chief', none: 'No parent assistant: it will be removed',
    details: { open: 'Open parent conversation', files: 'Files', yourAssistant: 'Your assistant' } },
  'zh-CN': { group: '笔记', research: '研究', chief: '团团', states: ['工作中', '等你处理'], titles: ['搭建状态看板', '撰写发布说明'], tag: '工作会话', subagentTag: '子代理',
    hide: '收起 团团 的工作会话', show: '展开 团团 的工作会话', dismiss: '移除 撰写发布说明', heading: '团团 的工作会话',
    cleanup: '被存成助手的子代理和工作会话（2）', clean: '清理…', confirmTitle: '清理 2 个会话？', confirm: '清理', parentOf: '团团 的工作会话', none: '没有所属助手，将被移除',
    details: { open: '打开上级对话', files: '文件', yourAssistant: '你的 AI 助手' } },
} as const;

for (const locale of ['en-US', 'zh-CN'] as const) test.describe(locale, () => {
  test.use({ locale });
  const w = words[locale];
  const branch = (page: Page) => page.locator('[data-work-sessions-of="chief"]');
  const rows = (page: Page) => branch(page).locator('[data-work-session-place]');

  test('nests a bot\'s work sessions in a list of their own beside its subagents, apart from staff bots and from subagents', async ({ page }, info) => {
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(url());
    await expect(rows(page)).toHaveCount(2);
    expect(await rows(page).locator('.lab-subagent-title').allTextContents()).toEqual([...w.titles]);
    expect(await rows(page).locator('.lab-subagent-tag').allTextContents()).toEqual([w.tag, w.tag]);
    expect(await rows(page).locator('.lab-subagent-state').allTextContents()).toEqual([...w.states]);
    await expect(branch(page).locator('.lab-subagent-toggle')).toContainText(w.heading);
    // Both lists sit under Chief's row, the subagents first, and neither is an assistant row.
    const chief = page.locator('.lab-bot-row', { has: page.locator('.lab-bot-name', { hasText: new RegExp(`^${w.chief}$`) }) });
    const chiefBox = (await chief.boundingBox())!, first = (await rows(page).first().boundingBox())!, subagent = (await page.locator('[data-subagents-of="chief"]').boundingBox())!;
    expect(first.y).toBeGreaterThan(chiefBox.y + chiefBox.height - 1);
    expect(first.y).toBeGreaterThan(subagent.y + subagent.height - 1);
    expect(first.x).toBeGreaterThan(chiefBox.x + 8);
    expect(await group(page, w.group).locator('[data-bot-place]').count()).toBe(3);
    await expect(rows(page).first().locator('.orchard-avatar-body')).toHaveCount(0);
    await expect(rows(page).first().locator('svg').first()).toBeVisible();
    // Styled apart: a filled tag where a subagent's is outlined, and the list's own rail.
    const tag = (selector: string) => page.locator(selector).first().locator('.lab-subagent-tag').evaluate(node => { const style = getComputedStyle(node); return { background: style.backgroundColor, border: style.borderTopColor }; });
    const work = await tag('[data-work-session-place]'), subagentTag = await tag('[data-subagent-place]');
    expect(work.background).not.toBe(subagentTag.background);
    expect(await page.locator('[data-subagent-place] .lab-subagent-tag').first().textContent()).toBe(w.subagentTag);
    const staff = group(page, w.research).locator('.lab-bot-row').nth(1);
    await expect(staff.locator('.orchard-avatar-body, [data-shape]').first()).toBeVisible();
    await shot(page, info, locale, 'nested-rows');
    if (locale === 'zh-CN') expect(await englishWords(page, { skip: ['[data-subagent-place]', '[data-work-session-place]', '.lab-bot-conversation'], allow: ['claude'] })).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('folds the work sessions behind their own toggle that keeps a dot for one waiting for the person, and dismisses one', async ({ page }, info) => {
    await page.goto(url());
    await branch(page).getByRole('button', { name: w.hide, exact: true }).click();
    await expect(rows(page).first()).toBeHidden();
    await expect(branch(page).locator('.lab-subagent-rollup[data-state="needs_you"]')).toBeVisible();
    await expect(page.locator('[data-subagent-place]').first()).toBeVisible();
    await shot(page, info, locale, 'folded');
    await branch(page).getByRole('button', { name: w.show, exact: true }).click();
    await expect(rows(page)).toHaveCount(2);
    await branch(page).getByRole('button', { name: w.dismiss, exact: true }).click();
    await expect(rows(page)).toHaveCount(1);
    expect(await rows(page).locator('.lab-subagent-title').allTextContents()).toEqual([w.titles[0]]);
    expect(await group(page, w.group).locator('[data-bot-place]').count()).toBe(3);
  });

  test('moves with its bot and cannot be dragged alone', async ({ page }) => {
    test.skip(phone(page), 'A phone drags from a handle Edit shows, on bots only.');
    await page.goto(url());
    const target = group(page, w.research).locator('.lab-chat-group-head');
    const from = rows(page).first(), start = (await from.boundingBox())!, end = (await target.boundingBox())!;
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(start.x + 12, start.y + 24, { steps: 3 });
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 10 });
    await expect(page.locator('.lab-roster-ghost')).toHaveCount(0);
    await page.mouse.up();
    await expect(group(page, w.group).locator('[data-work-sessions-of="chief"]')).toHaveCount(1);
    await expect(group(page, w.research).locator('[data-work-sessions-of]')).toHaveCount(0);
  });

  test('opens a work session as a conversation that takes input, with its own details: tag, bot, state and files, and nothing of a bot', async ({ page }, info) => {
    await page.goto(url('&pending=none'));
    await rows(page).nth(0).locator('.lab-subagent-open').click();
    await expect(rows(page).nth(0)).toHaveAttribute('data-current', 'true');
    const conversation = page.locator('.lab-bot-conversation');
    await expect(conversation).toContainText(w.titles[0]);
    await expect(conversation.getByRole('textbox').first()).toBeVisible();
    await conversation.getByRole('textbox').first().fill('Add the second column');
    await expect(conversation.getByTestId('prompt-submit')).toBeEnabled();
    // On a phone the details are a sheet that the conversation's title opens.
    if (phone(page) && await sheet(page).count() === 0) await page.locator('.lab-bot-conversation .lab-assistant-title').click();
    const details = phone(page) ? sheet(page) : page.locator('aside.lab-assistant-details');
    const card = details.locator('.lab-subagent-details');
    await expect(card).toBeVisible();
    await expect(card.locator('.lab-assistant-card-name')).toHaveText(w.titles[0]);
    await expect(card.locator('.lab-subagent-tag')).toHaveText(w.tag);
    await expect(card.locator('[data-subagent-parent]')).toContainText(w.chief);
    await expect(card.locator('[data-subagent-state]')).toHaveText(w.states[0]);
    await expect(card.getByText(w.details.files, { exact: true })).toBeVisible();
    await expect(card.locator('.lab-details-tabs')).toHaveCount(0);
    await expect(card.getByText(w.details.yourAssistant)).toHaveCount(0);
    await expect(card.locator('.lab-routines, .lab-bot-pause, [aria-label~="Mission" i], [aria-label*="使命"]')).toHaveCount(0);
    await expect(card.getByRole('textbox', { name: /\bMission\b|使命/i })).toHaveCount(0);
    await expect(card.getByText('Harness / Agent', { exact: true })).toBeVisible();
    await expect(card.getByTestId('session-model-button')).toBeVisible();
    const box = (await card.boundingBox())!, view = page.viewportSize()!;
    expect(box.x + box.width).toBeLessThanOrEqual(view.width + 1);
    await shot(page, info, locale, 'details');
    // Open parent conversation leaves the work session for its bot, whose details are the bot's again.
    await card.getByRole('button', { name: w.details.open, exact: true }).click();
    await expect(page.locator('.lab-subagent-details')).toHaveCount(0);
    await expect(rows(page).nth(0)).not.toHaveAttribute('data-current', 'true');
    if (phone(page) && await sheet(page).count() === 0) await page.locator('.lab-bot-conversation .lab-assistant-title').click();
    await expect((phone(page) ? sheet(page) : page.locator('aside.lab-assistant-details')).getByText(w.details.yourAssistant)).toBeVisible();
  });

  test('lists sub-sessions saved as plain assistants, changes nothing until confirmed, then nests or removes them', async ({ page }, info) => {
    await page.goto(url('&workstray=1'));
    const section = page.locator('.lab-stray-subagents');
    await expect(section.getByRole('heading', { name: w.cleanup })).toBeVisible();
    const items = section.locator('[data-stray-subagent]');
    await expect(items).toHaveCount(2);
    await expect(items.first().locator('.lab-stray-parent')).toHaveText(w.parentOf);
    await expect(items.nth(1).locator('.lab-stray-parent')).toHaveText(w.none);
    // Neither is a bot row, whatever the group saved.
    expect(await group(page, w.group).locator('[data-bot-place]').count()).toBe(3);
    await section.scrollIntoViewIfNeeded();
    await shot(page, info, locale, 'cleanup-list');
    await section.getByRole('button', { name: w.clean, exact: true }).click();
    await expect(sheet(page).getByRole('heading', { name: w.confirmTitle })).toBeVisible();
    await shot(page, info, locale, 'cleanup-confirm');
    await sheet(page).getByRole('button', { name: w.confirm, exact: true }).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(section).toHaveCount(0);
    await expect(rows(page)).toHaveCount(3);
    expect(await group(page, w.group).locator('[data-bot-place]').count()).toBe(3);
  });
});
