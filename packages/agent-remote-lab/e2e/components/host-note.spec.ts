// Component projects: webkit-desktop, webkit-mobile
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

// A computer's environment note (docs/current/agent-remote/components/computer-page.md, P27-P30): the card below the Name card, the in-place editor with its
// count and limit, the history with restore, the read-only view of a lent computer, and the refusals. The `host-notes` fixture has no Relay.
const SHOTS = '/tmp/host-notes-shots';
const words = {
  en: { title: 'Environment note', edit: 'Edit', add: 'Add a note', save: 'Save', cancel: 'Cancel', history: 'History', hide: 'Hide history', empty: 'No note yet.', current: 'Current',
    editedBy: 'Last edited by the owner', byBot: 'Chief (bot)', why: 'Reason: the build failed on node 18', restore: (n: number) => `Restore version ${n}`, restored: 'Restored from version 1',
    over: (count: number) => `The note is ${count} characters; the limit is 2000. Shorten it to save.`, forbidden: 'Only the owner of this computer can change its note.',
    failed: 'The note could not be saved. Try again.', refused: 'The note was not saved: Not saved: it contains something shaped like a credential', lent: 'The owner has not written a note', version: (n: number) => `Version ${n}` },
  zh: { title: '环境说明', edit: '编辑', add: '添加说明', save: '保存', cancel: '取消', history: '历史', hide: '收起历史', empty: '还没有说明。', current: '当前',
    editedBy: '最后由所有者编辑', byBot: 'Chief（bot）', why: '原因：the build failed on node 18', restore: (n: number) => `恢复版本 ${n}`, restored: '恢复自版本 1',
    over: (count: number) => `说明有 ${count} 个字符，上限是 2000。请缩短后再保存。`, forbidden: '只有这台电脑的所有者可以修改它的说明。',
    failed: '没能保存说明，再试一次吧。', refused: '没有保存说明：Not saved: it contains something shaped like a credential', lent: '所有者还没有为这台电脑写说明', version: (n: number) => `版本 ${n}` },
} as const;
const open = async (page: Page, query = '') => {
  await page.goto(`/e2e/fixtures/host-notes.html?${query}`);
  await page.locator('.lab-host-card .lab-host-open').first().click();
  await expect(page.locator('.lab-host-page')).toBeVisible();
};
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const card = (page: Page) => page.locator('.lab-host-page .lab-setting-section').nth(1);
async function shoot(page: Page, name: string, project: string, locale: string) {
  mkdirSync(SHOTS, { recursive: true });
  await card(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/${name}-${project}-${locale}.png`, fullPage: true });
}

for (const locale of ['en', 'zh'] as const) {
  test.describe(locale, () => {
    test.use({ locale: locale === 'zh' ? 'zh-CN' : 'en-US' });
    const w = words[locale];

    test('shows the note in a card below the Name card, with who last edited it', async ({ page }, info) => {
      await open(page);
      const sections = page.locator('.lab-host-page .lab-setting-section');
      await expect(sections.nth(0)).toContainText('Main Mac');
      await expect(sections.nth(1)).toContainText(w.title);
      await expect(card(page)).toContainText('Front-end repos under ~/work, use Claude. Small memory: at most 2 sessions.');
      await expect(card(page)).toContainText('.NET and Windows tasks use Codex in D:\\repos.');
      await expect(card(page)).toContainText(w.editedBy);
      await expect(card(page).getByRole('button', { name: w.edit })).toBeVisible();
      expect(await fits(page)).toBe(true);
      await shoot(page, 'note-card', info.project.name, locale);
    });

    test('edits in place with a count, saves, and the card shows the new text', async ({ page }, info) => {
      await open(page);
      await card(page).getByRole('button', { name: w.edit }).click();
      const area = card(page).getByRole('textbox');
      await expect(area).toBeFocused();
      await expect(card(page)).toContainText('/ 2000');
      await area.fill('Windows box: use Codex in D:\\repos.');
      await expect(card(page)).toContainText('35 / 2000');
      await shoot(page, 'note-editing', info.project.name, locale);
      await card(page).getByRole('button', { name: w.save }).click();
      await expect(card(page).getByRole('textbox')).toHaveCount(0);
      await expect(card(page)).toContainText('Windows box: use Codex in D:\\repos.');
      expect(await fits(page)).toBe(true);
    });

    test('Cancel and Escape leave the note alone', async ({ page }) => {
      await open(page);
      await card(page).getByRole('button', { name: w.edit }).click();
      await card(page).getByRole('textbox').fill('changed');
      await card(page).getByRole('button', { name: w.cancel }).click();
      await expect(card(page)).not.toContainText('changed');
      await card(page).getByRole('button', { name: w.edit }).click();
      await card(page).getByRole('textbox').fill('changed');
      await page.keyboard.press('Escape');
      await expect(card(page).getByRole('textbox')).toHaveCount(0);
      await expect(card(page)).not.toContainText('changed');
    });

    test('a note over the limit says by how much and cannot be saved', async ({ page }, info) => {
      await open(page);
      await card(page).getByRole('button', { name: w.edit }).click();
      await card(page).getByRole('textbox').fill('x'.repeat(2013));
      await expect(card(page).getByRole('alert')).toHaveText(w.over(2013));
      await expect(card(page).getByRole('button', { name: w.save })).toBeDisabled();
      await shoot(page, 'note-over-limit', info.project.name, locale);
    });

    test('shows the history newest first and restores an earlier version as a new edit', async ({ page }, info) => {
      await open(page);
      await card(page).getByRole('button', { name: w.history }).click();
      const versions = page.locator('.lab-host-note-version');
      await expect(versions).toHaveCount(3);
      await expect(versions.nth(0)).toContainText(w.version(3));
      await expect(versions.nth(0)).toContainText(w.current);
      await expect(versions.nth(1)).toContainText(w.byBot);
      await expect(versions.nth(1)).toContainText(w.why);
      await expect(versions.nth(0).getByRole('button')).toHaveCount(0);
      expect(await fits(page)).toBe(true);
      await shoot(page, 'note-history', info.project.name, locale);
      await card(page).getByRole('button', { name: w.restore(1) }).click();
      await expect(versions).toHaveCount(4);
      await expect(versions.nth(0)).toContainText(w.version(4));
      await expect(versions.nth(0)).toContainText(w.restored);
      await expect(card(page).locator('.lab-host-note-text')).toHaveText('Front-end repos under ~/work, use Claude.');
      await shoot(page, 'note-restored', info.project.name, locale);
      await card(page).getByRole('button', { name: w.hide }).click();
      await expect(versions).toHaveCount(0);
    });

    test('shows a note a bot wrote while the page was open, and then the history has it', async ({ page }) => {
      await open(page);
      await card(page).getByRole('button', { name: w.history }).click();
      await expect(page.locator('.lab-host-note-version')).toHaveCount(3);
      await page.evaluate(() => (window as unknown as { botWrites(text: string): void }).botWrites('Node is v22 now; builds work here.'));
      await expect(card(page).locator('.lab-host-note-text')).toHaveText('Node is v22 now; builds work here.');
      await expect(card(page)).toContainText(w.byBot);
      await expect(page.locator('.lab-host-note-version')).toHaveCount(4);
    });

    test('says why a save failed and keeps the editor open', async ({ page }, info) => {
      for (const [mode, text] of [['refused', w.refused], ['forbidden', w.forbidden], ['offline', w.failed]] as const) {
        await open(page, `fail=${mode}`);
        await card(page).getByRole('button', { name: w.edit }).click();
        await card(page).getByRole('textbox').fill('A fine note');
        await card(page).getByRole('button', { name: w.save }).click();
        await expect(card(page).getByRole('alert').first()).toContainText(text);
        await expect(card(page).getByRole('textbox')).toHaveValue('A fine note');
        if (mode === 'refused') await shoot(page, 'note-refused', info.project.name, locale);
      }
    });

    test('offers the first note when there is none', async ({ page }) => {
      await open(page, 'note=none');
      await expect(card(page)).toContainText(w.empty);
      await card(page).getByRole('button', { name: w.add }).click();
      await card(page).getByRole('textbox').fill('Use Claude here.');
      await card(page).getByRole('button', { name: w.save }).click();
      await expect(card(page).locator('.lab-host-note-text')).toHaveText('Use Claude here.');
    });

    test('gives the recipient of a lent computer the note to read, with no editor and no history', async ({ page }, info) => {
      await open(page, 'host=lent');
      await expect(card(page)).toContainText('Front-end repos under ~/work, use Claude. Small memory');
      await expect(card(page).getByRole('button')).toHaveCount(0);
      await expect(card(page)).not.toContainText(w.history);
      await shoot(page, 'note-recipient', info.project.name, locale);
      await open(page, 'host=lent&note=none');
      await expect(card(page)).toContainText(w.lent);
    });
  });
}
