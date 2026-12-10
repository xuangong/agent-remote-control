// Component projects: webkit-desktop, webkit-mobile
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { contrastFailures } from './contrast.js';

// Two-party threads on builder states (no Relay; `conversation-column.md` V15, V16): a bot's exchanges with other bots as marker lines, and the
// read-only thread a marker opens, a sheet on a phone and a pane on a desktop. Phone 320 and 390 and desktop 1280, light and dark, English and
// Chinese; the project decides Chromium or WebKit. `THREAD_SHOTS=<dir>` also writes screenshots.
const shots = process.env.THREAD_SHOTS;
const FIXTURE = '/e2e/fixtures/two-party-threads.html';
const WORDS = {
  'en-US': { to: 'Message to Press Officer', from: 'Message from Press Officer', more: 'and 2 more conversations', readOnly: 'Read-only', search: 'Thursday', title: 'Press Officer and OrchardBot', back: 'To ask something, write to OrchardBot.' },
  'zh-CN': { to: '发消息给 新闻发言人', from: '消息来自 新闻发言人', more: '另有 2 段对话', readOnly: '只读', search: '周四', title: '新闻发言人 与 OrchardBot', back: '有事请在 OrchardBot 的对话里说。' },
} as const;
const SIZES = [{ name: 'phone-320', width: 320, height: 700 }, { name: 'phone-390', width: 390, height: 844 }, { name: 'desktop', width: 1280, height: 800 }] as const;

const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  const [language, scheme] = await page.evaluate(() => [navigator.language.startsWith('zh') ? 'zh' : 'en', matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light']);
  await page.screenshot({ path: `${shots}/${page.viewportSize()!.width}-${language}-${scheme}-${name}.png` });
};
const markerLines = (page: Page) => page.locator('.agent-exchange-markers .orchard-marker-line');

for (const locale of ['en-US', 'zh-CN'] as const) for (const scheme of ['light', 'dark'] as const) for (const size of SIZES) {
  test.describe(`${locale} ${scheme} ${size.name}`, () => {
    test.use({ locale, colorScheme: scheme, viewport: { width: size.width, height: size.height } });
    const words = WORDS[locale];

    test('shows each exchange as one centred marker line, the bot\'s words as bubbles, and no frame or send call', async ({ page }) => {
      await page.goto(FIXTURE);
      // The first turn's four sends stack two lines and "and 2 more"; the acknowledgement, the answer and the thanks follow.
      await expect(markerLines(page)).toHaveCount(6);
      await expect(markerLines(page).nth(0)).toContainText(words.to);
      await expect(markerLines(page).nth(2)).toHaveText(words.more);
      await expect(markerLines(page).nth(3)).toContainText(words.from);
      await expect(page.getByText('mcp__agent_remote__message')).toHaveCount(0);
      await expect(page.getByText('This is a message from another bot')).toHaveCount(0);
      await expect(page.locator('.agent-message-assistant')).not.toHaveCount(0);
      const geometry = await markerLines(page).evaluateAll(lines => lines.map(line => {
        const box = line.getBoundingClientRect(), column = line.closest('.agent-timeline-entries')!.getBoundingClientRect(), text = line.querySelector('.orchard-marker-line-text')!;
        const verb = text.querySelector('span');
        return { centre: Math.abs(box.left + box.width / 2 - (column.left + column.width / 2)), height: box.height, lines: Math.round(text.getBoundingClientRect().height / parseFloat(getComputedStyle(text).lineHeight)),
          right: box.right, verbCut: verb ? verb.scrollWidth > verb.clientWidth + 1 : false };
      }));
      const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
      for (const line of geometry) {
        expect(line.centre).toBeLessThanOrEqual(2);
        expect(line.lines).toBe(1);
        expect(line.right).toBeLessThanOrEqual(size.width);
        expect(line.verbCut).toBe(false);
        if (coarse) expect(line.height).toBeGreaterThanOrEqual(44);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
      expect(await contrastFailures(page)).toEqual([]);
      await shoot(page, 'markers');
      await markerLines(page).nth(2).click();
      await expect(markerLines(page)).toHaveCount(7);
    });

    test('opens the read-only thread: a sheet on a phone, a pane beside the conversation on a desktop', async ({ page }) => {
      await page.goto(FIXTURE);
      await markerLines(page).nth(3).click();
      const thread = page.locator('.agent-thread');
      await expect(thread).toBeVisible();
      if (size.width <= 760) await expect(page.locator('dialog.orchard-sheet[open] .agent-thread')).toBeVisible();
      else {
        const pane = await page.locator('.agent-thread-pane').boundingBox();
        expect(pane!.width).toBeLessThanOrEqual(420);
        expect(Math.round(pane!.x + pane!.width)).toBe(size.width);
        await expect(thread.locator('.agent-thread-title')).toHaveText(words.title);
      }
      await expect(thread.locator('.agent-thread-pair .orchard-avatar')).toHaveCount(2);
      await expect(thread.locator('.agent-thread-read-only')).toContainText(words.readOnly);
      await expect(thread.locator('textarea, [contenteditable="true"], .agent-composer')).toHaveCount(0);
      await expect(thread.locator('.agent-thread-message')).toHaveCount(4);
      expect(await thread.locator('.agent-thread-message').evaluateAll(items => items.map(item => (item as HTMLElement).dataset.side))).toEqual(['mine', 'theirs', 'theirs', 'mine']);
      await expect(thread.locator('[data-receipt]').first()).toHaveAttribute('data-receipt', 'answered');
      await expect(markerLines(page).nth(3)).toHaveAttribute('data-current', '');
      await expect(markerLines(page).nth(3)).not.toHaveAttribute('data-unread', '');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
      expect(await contrastFailures(page)).toEqual([]);
      await shoot(page, 'thread');
      await expect(thread.locator('.agent-thread-footer')).toContainText(words.back);
      await thread.locator('.agent-thread-footer .orchard-button').click();
      await expect(page.locator('.agent-thread')).toHaveCount(0);
    });

    test('searches the thread and opens Trace at a message', async ({ page }) => {
      await page.goto(FIXTURE);
      await markerLines(page).nth(3).click();
      const thread = page.locator('.agent-thread');
      await thread.locator('.agent-thread-header .agent-thread-icon').first().click();
      await thread.locator('.agent-thread-search input').fill(words.search);
      await expect(thread.locator('.agent-thread-search-count')).toHaveText('1 / 1');
      await expect(thread.locator('.agent-thread-message[data-current]')).toHaveCount(1);
      await thread.locator('.agent-thread-message[data-side="theirs"] .agent-thread-trace').last().click();
      expect(await page.evaluate(() => (window as unknown as { traced?: string }).traced)).toBeTruthy();
    });
  });
}

test('draws a sub-session and a subagent with their bot\'s shape, their badge from 20 px and none below', async ({ page }) => {
  await page.goto(`${FIXTURE}?view=kinds`);
  for (const size of [16, 24, 32]) {
    await expect(page.locator(`[data-kind-sample="bot-${size}"] .orchard-avatar-badge`)).toHaveCount(0);
    for (const kind of ['sub_session', 'subagent']) await expect(page.locator(`[data-kind-sample="${kind}-${size}"] .orchard-avatar-badge`)).toHaveCount(size >= 20 ? 1 : 0);
  }
  await shoot(page, 'kinds');
});
