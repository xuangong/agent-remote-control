// Component projects: webkit-desktop, orchard-phone-webkit
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { englishWords } from './english-words.js';

// A bot's native subagents in Chats: nested under their bot with a Subagent tag and what they are doing, apart from a staff bot, not
// draggable alone (they move with their bot), collapsible and dismissible; opening one shows its conversation; and the cleanup of
// subagents an earlier build saved as assistants lists them and asks first. Run in English and Chinese, on a desktop and a phone.

const phone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 430;
const url = (query = '') => `/e2e/fixtures/assistant-conversation.html?layout=bot&mode=bot&groups=1&team=1&subagents=1${query}`;
const shot = (page: Page, info: TestInfo, locale: string, name: string) => page.screenshot({ path: `/tmp/subagent-shots/${info.project.name}-${locale}-${name}.png` });
const group = (page: Page, title: string) => page.locator('.lab-chat-group').filter({ has: page.locator('.lab-chat-group-title', { hasText: new RegExp(`^\\s*${title}\\s*$`) }) });
const sheet = (page: Page) => page.locator('dialog[open]');

const words = {
  'en-US': { group: 'Notes', research: 'Research', chief: 'Chief', states: ['Working', 'Waiting for you', 'Done'], titles: ['Explore the notes folder', 'Check the release checklist', 'Audit the logs'], tag: 'Subagent',
    hide: 'Hide subagents of Chief', show: 'Show subagents of Chief', dismiss: 'Dismiss Audit the logs', readOnly: 'This subagent is read-only. Send it messages from its parent conversation.',
    cleanup: 'Subagents and work sessions saved as assistants (2)', clean: 'Clean up…', confirmTitle: 'Clean up 2 sessions?', confirm: 'Clean up', details: { open: 'Open parent conversation', parent: 'Parent', state: 'State', files: 'Files', yourAssistant: 'Your assistant' }, parentOf: 'Subagent of Chief', none: 'No parent assistant: it will be removed', staffOf: /Staff of/ },
  'zh-CN': { group: '笔记', research: '研究', chief: '团团', states: ['工作中', '等你处理', '已完成'], titles: ['看看 notes 文件夹', '核对发布清单', '检查日志'], tag: '子代理',
    hide: '收起 团团 的子代理', show: '展开 团团 的子代理', dismiss: '移除 检查日志', readOnly: '这个子代理只能看，不能直接给它发消息，请在它的上级对话里发。',
    cleanup: '被存成助手的子代理和工作会话（2）', clean: '清理…', confirmTitle: '清理 2 个会话？', confirm: '清理', details: { open: '打开上级对话', parent: '上级', state: '状态', files: '文件', yourAssistant: '你的 AI 助手' }, parentOf: '团团 的子代理', none: '没有所属助手，将被移除', staffOf: /的下属|下属/ },
} as const;

for (const locale of ['en-US', 'zh-CN'] as const) test.describe(locale, () => {
  test.use({ locale });
  const w = words[locale];
  const branch = (page: Page) => page.locator('[data-subagents-of="chief"]');
  const rows = (page: Page) => branch(page).locator('[data-subagent-place]');

  test('nests a bot\'s subagents under its row with a tag and a state, apart from a staff bot', async ({ page }, info) => {
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(url());
    await expect(rows(page)).toHaveCount(3);
    expect(await rows(page).locator('.lab-subagent-title').allTextContents()).toEqual([...w.titles]);
    expect(await rows(page).locator('.lab-subagent-tag').allTextContents()).toEqual([w.tag, w.tag, w.tag]);
    expect(await rows(page).locator('.lab-subagent-state').allTextContents()).toEqual([...w.states]);
    // The subagents sit indented under Chief's row, inside Chief's branch, and are no assistant rows.
    const chief = page.locator('.lab-bot-row', { has: page.locator('.lab-bot-name', { hasText: new RegExp(`^${w.chief}$`) }) });
    const chiefBox = (await chief.boundingBox())!, first = (await rows(page).first().boundingBox())!;
    expect(first.y).toBeGreaterThan(chiefBox.y + chiefBox.height - 1);
    expect(first.x).toBeGreaterThan(chiefBox.x + 8);
    expect(await group(page, w.group).locator('.lab-bot-row [data-bot-place], [data-bot-place]').count()).toBe(3);
    await expect(rows(page).first().locator('svg').first()).toBeVisible();
    await expect(rows(page).first().locator('.orchard-avatar-body')).toHaveCount(0);
    // A staff bot keeps its avatar and its tag, which a subagent has neither of.
    const staff = group(page, w.research).locator('.lab-bot-row').nth(1);
    await expect(staff.locator('[data-chief]')).toBeVisible();
    await expect(staff.locator('.orchard-avatar-body, [data-shape]').first()).toBeVisible();
    await shot(page, info, locale, 'nested-rows');
    if (locale === 'zh-CN') expect(await englishWords(page, { skip: ['[data-subagent-place]', '.lab-bot-conversation'], allow: ['claude'] })).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('folds a bot\'s subagents behind a toggle that keeps a dot for one waiting for the person, and dismisses one', async ({ page }, info) => {
    await page.goto(url());
    const toggle = branch(page).getByRole('button', { name: w.hide, exact: true });
    await toggle.click();
    await expect(rows(page).first()).toBeHidden();
    await expect(branch(page).locator('.lab-subagent-rollup[data-state="needs_you"]')).toBeVisible();
    await shot(page, info, locale, 'folded');
    await branch(page).getByRole('button', { name: w.show, exact: true }).click();
    await expect(rows(page)).toHaveCount(3);
    await branch(page).getByRole('button', { name: w.dismiss, exact: true }).click();
    await expect(rows(page)).toHaveCount(2);
    expect(await rows(page).locator('.lab-subagent-title').allTextContents()).toEqual([w.titles[0], w.titles[1]]);
    expect(await group(page, w.group).locator('[data-bot-place]').count()).toBe(3);
  });

  test('cannot be dragged alone, and moves with its bot', async ({ page }) => {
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
    await expect(group(page, w.group).locator('[data-subagents-of="chief"]')).toHaveCount(1);
    await expect(group(page, w.research).locator('[data-subagents-of]')).toHaveCount(0);
    // The bot's own drag takes its subagents along.
    const chiefRow = group(page, w.group).locator('.lab-bot-row').first(), chiefBox = (await chiefRow.boundingBox())!, head = (await target.boundingBox())!;
    await page.mouse.move(chiefBox.x + chiefBox.width / 2, chiefBox.y + chiefBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(chiefBox.x + 12, chiefBox.y + 24, { steps: 3 });
    await page.mouse.move(head.x + head.width / 2, head.y + head.height / 2, { steps: 10 });
    await page.mouse.up();
    await expect(group(page, w.research).locator('[data-subagents-of="chief"] [data-subagent-place]')).toHaveCount(3);
  });

  test('opens a subagent as a conversation that says where to write when its provider takes no input, and keeps its approval', async ({ page }, info) => {
    await page.goto(url());
    await rows(page).nth(1).locator('.lab-subagent-open').click();
    await expect(rows(page).nth(1)).toHaveAttribute('data-current', 'true');
    const conversation = page.locator('.lab-bot-conversation');
    await expect(conversation).toContainText(w.titles[1]);
    // The disabled composer says it once, in its placeholder; the line under it stays for assistive technology and is not shown.
    await expect(conversation.getByTestId('prompt-input')).toHaveAttribute('placeholder', w.readOnly);
    await expect(conversation.getByTestId('prompt-input')).toBeDisabled();
    await expect(conversation.getByText(w.readOnly, { exact: true })).toHaveCount(1);
    await expect(conversation.locator('.agent-composer-note').filter({ hasText: w.readOnly })).toBeHidden();
    await expect(conversation.getByTestId('prompt-submit')).toBeDisabled();
    await expect(conversation.locator('[data-choice="allow"]').first()).toBeEnabled();
    await shot(page, info, locale, 'read-only-subagent');
  });

  test('shows a subagent\'s own details: a Subagent tag, its parent with a way back, its state and files, and nothing of a bot', async ({ page }, info) => {
    await page.goto(url());
    await rows(page).nth(0).locator('.lab-subagent-open').click();
    await expect(rows(page).nth(0)).toHaveAttribute('data-current', 'true');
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
    // None of a bot's parts: its tabs, role, mission, setup, routines, pause row or "Your assistant".
    await expect(card.locator('.lab-details-tabs')).toHaveCount(0);
    await expect(card.getByText(w.details.yourAssistant)).toHaveCount(0);
    await expect(card.locator('.lab-routines, .lab-bot-pause, [aria-label*="Mission" i]')).toHaveCount(0);
    const box = (await card.boundingBox())!, view = page.viewportSize()!;
    expect(box.x + box.width).toBeLessThanOrEqual(view.width + 1);
    await expect(card.getByRole('button', { name: w.details.open, exact: true })).toBeVisible();
    await shot(page, info, locale, 'details');
    await page.screenshot({ path: `/tmp/subagent-shots/details-${info.project.name}-${locale}.png` });
    // Open parent conversation leaves the subagent for its bot, whose details are the bot's again.
    await card.getByRole('button', { name: w.details.open, exact: true }).click();
    await expect(page.locator('.lab-subagent-details')).toHaveCount(0);
    await expect(rows(page).nth(0)).not.toHaveAttribute('data-current', 'true');
    if (phone(page) && await sheet(page).count() === 0) await page.locator('.lab-bot-conversation .lab-assistant-title').click();
    await expect((phone(page) ? sheet(page) : page.locator('aside.lab-assistant-details')).getByText(w.details.yourAssistant)).toBeVisible();
  });

  test('opens a subagent whose provider takes input with its composer open', async ({ page }, info) => {
    await page.goto(url('&input=open&pending=none'));
    await rows(page).first().locator('.lab-subagent-open').click();
    const conversation = page.locator('.lab-bot-conversation');
    await expect(conversation.getByRole('textbox').first()).toBeVisible();
    await conversation.getByRole('textbox').first().fill('Look at the second file');
    await expect(conversation.getByTestId('prompt-submit')).toBeEnabled();
    await expect(conversation.locator('.agent-composer-note.agent-visually-hidden, .agent-composer-note').first()).not.toHaveText(w.readOnly);
    await shot(page, info, locale, 'writable-subagent');
  });

  test('lists subagents an earlier build saved as assistants, changes nothing until confirmed, then nests or removes them', async ({ page }, info) => {
    await page.goto(url('&stray=1'));
    const section = page.locator('.lab-stray-subagents');
    await expect(section.getByRole('heading', { name: w.cleanup })).toBeVisible();
    const items = section.locator('[data-stray-subagent]');
    await expect(items).toHaveCount(2);
    await expect(items.first().locator('.lab-stray-parent')).toHaveText(w.parentOf);
    await expect(items.nth(1).locator('.lab-stray-parent')).toHaveText(w.none);
    await section.scrollIntoViewIfNeeded();
    await shot(page, info, locale, 'cleanup-list');
    await section.getByRole('button', { name: w.clean, exact: true }).click();
    await expect(sheet(page).getByRole('heading', { name: w.confirmTitle })).toBeVisible();
    expect(await rows(page).count()).toBe(4);
    await shot(page, info, locale, 'cleanup-confirm');
    await sheet(page).getByRole('button', { name: w.confirm, exact: true }).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(section).toHaveCount(0);
    await expect(rows(page)).toHaveCount(4);
    expect(await group(page, w.group).locator('[data-bot-place]').count()).toBe(3);
  });
});
