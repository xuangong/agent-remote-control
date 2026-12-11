// Component projects: orchard-phone-chromium, orchard-phone-webkit
import { expect, test } from '@playwright/test';

// Content only (Concise) on a phone shows every word the assistant wrote in the turn, in order, and no tool row: the remarks between
// its tool calls and its answer are bubbles after one closed work line, and opening the line shows the tools alone
// (conversation-column V17).
const PAGE = '/e2e/fixtures/content-only.html';
const WORDS = ['对，这个数字很可疑', '第 2 次运行在 0.3.47 发布之前', 'You\'re right, that number is off'];

for (const locale of ['zh-CN', 'en-US'] as const) {
  test.describe(locale, () => {
    test.use({ locale });

    test('every message of the turn shows in order outside one closed work line, and no tool row shows', async ({ page }, testInfo) => {
      await page.goto(PAGE);
      const turn = page.locator('.agent-turn');
      const line = turn.locator('.agent-work-line');
      await expect(line).toHaveCount(1);
      await expect(line.locator('> button')).toHaveText(locale === 'zh-CN' ? '用了 2 个工具' : 'Used 2 tools');
      await expect(line.locator('> button')).toHaveAttribute('aria-expanded', 'false');

      const messages = turn.locator('.agent-message').filter({ hasNotText: '一次summary cost' });
      await expect(messages).toHaveCount(3);
      for (const [index, words] of WORDS.entries()) {
        const message = messages.nth(index);
        await expect(message).toContainText(words);
        await expect(message).toBeVisible();
        expect(await message.evaluate(node => !node.closest('.agent-work-line'))).toBe(true);
      }
      await expect(turn).not.toContainText('mcp__agent_remote');
      // The messages stack top to bottom in the order they were written, below the line.
      const tops = [await line.boundingBox(), ...await Promise.all(WORDS.map((_, index) => messages.nth(index).boundingBox()))].map(box => box!.y);
      expect(tops).toEqual([...tops].sort((a, b) => a - b));
      await page.screenshot({ path: testInfo.outputPath(`closed-${locale}.png`), fullPage: true });

      // Opened, the line holds the two tool calls and none of the words.
      await line.locator('> button').click();
      await expect(line.locator('.agent-work-steps .agent-timeline-entry')).toHaveCount(2);
      await expect(line.locator('.agent-message')).toHaveCount(0);
      await expect(messages).toHaveCount(3);
      await page.screenshot({ path: testInfo.outputPath(`open-${locale}.png`), fullPage: true });
    });
  });
}
