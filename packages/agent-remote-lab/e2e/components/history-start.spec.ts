import { expect, test, type Locator } from '@playwright/test';

// Component projects: webkit-desktop, webkit-mobile

// V19 of conversation-column.md: "Load earlier activity" shows only while there may be older rows to read.
test.beforeEach(async ({ page }) => { await page.goto('/e2e/fixtures/workbench.html'); });

async function readingOffset(timeline: Locator): Promise<number> {
  return timeline.evaluate(element => element.getBoundingClientRect().top + parseFloat(getComputedStyle(element).paddingTop)
    - element.firstElementChild!.getBoundingClientRect().top);
}

test('removes Load earlier activity once scrolling up reads nothing older, and keeps the first message in place', async ({ page }) => {
  const timeline = page.getByTestId('timeline');
  await expect(page.getByRole('button', { name: 'Load earlier activity' })).toHaveCount(1);
  // Going to the top reads the older page by itself.
  await timeline.focus();
  await page.keyboard.press('Home');
  await expect(page.getByRole('button', { name: 'Loading earlier activity…' })).toBeDisabled();
  const first = timeline.locator('.agent-timeline-entry').first();
  await expect(first).toContainText('Message 20.');
  await page.getByRole('button', { name: 'Complete history with nothing older' }).click();
  await expect(page.locator('.agent-history-controls')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /earlier activity/ })).toHaveCount(0);
  await expect(timeline.locator('.agent-timeline-entry')).toHaveCount(30);
  await expect(first).toContainText('Message 20.');
  // The start is reached: nothing above the first message, which stays at the top of the conversation.
  await expect.poll(() => readingOffset(timeline)).toBeLessThan(80);
});

test('removes Load earlier activity once pressing it reads nothing older', async ({ page }) => {
  // WebKit's scroll into view does not reach the top of a column-reverse scroller, so the control is pressed from the keyboard.
  await page.getByRole('button', { name: 'Load earlier activity' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Loading earlier activity…' })).toBeDisabled();
  await page.getByRole('button', { name: 'Complete history with nothing older' }).click();
  await expect(page.locator('.agent-history-controls')).toHaveCount(0);
});
