// Component projects: webkit-desktop
import { expect, test } from '@playwright/test';

// A turn's answer is its content: it shows outside the work fold as an assistant message whether the fold is open or closed, also when the
// turn ends on a late command. The fold's summary counts every step of the turn.
const PAGE = '/e2e/fixtures/answer-after-work.html';

for (const locale of ['zh-CN', 'en-US'] as const) {
  test.describe(locale, () => {
    test.use({ locale });

    test('the answer stays visible outside the work fold, closed or open', async ({ page }, testInfo) => {
      await page.goto(PAGE);
      const fold = page.locator('.agent-work-line');
      const summary = fold.locator('> button');
      await expect(summary).toHaveText(locale === 'zh-CN' ? '用了 3 个工具，跑了 3 条命令' : 'Used 3 tools, ran 3 commands');
      const answer = page.locator('.agent-turn .agent-message', { hasText: '这个例行任务不是我挂的' });
      const remark = page.locator('.agent-turn .agent-message', { hasText: 'The full gate passed' });

      // Closed: the fold shows no step, and the answer and the remark are messages of the turn, after it.
      await expect(summary).toHaveAttribute('aria-expanded', 'false');
      await expect(fold.locator('.agent-work-steps')).toHaveCount(0);
      for (const message of [answer, remark]) {
        await expect(message).toBeVisible();
        expect(await message.evaluate(node => !node.closest('.agent-work-line'))).toBe(true);
      }
      expect(await answer.evaluate(node => node.closest('.agent-turn')!.querySelector('.agent-work-line')!.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
      await expect(answer.locator('strong').first()).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`closed-${locale}.png`) });

      // Open: the six steps are in the fold, the messages are still outside it.
      await summary.click();
      await expect(fold.locator('.agent-work-steps .agent-timeline-entry')).toHaveCount(6);
      await expect(fold.locator('.agent-message')).toHaveCount(0);
      await expect(answer).toBeVisible();
      await expect(remark).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`open-${locale}.png`) });
    });
  });
}
