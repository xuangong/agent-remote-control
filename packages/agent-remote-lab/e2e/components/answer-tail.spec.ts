// Component projects: webkit-desktop, webkit-mobile
import { expect, test } from '@playwright/test';

test('only visible answers carry bubbles, timestamps and the last avatar during streaming and replay', async ({ page }) => {
  const url = '/e2e/fixtures/timeline-time.html?tail';
  const answers = page.locator('.orchard-bubble-row[data-from="theirs"]');
  const check = async (texts: string[]) => {
    await expect(answers.locator('.agent-message-assistant')).toHaveText(texts);
    await expect(page.locator('.agent-bubble-time[data-side="theirs"]')).toHaveCount(texts.length);
    await expect(answers.getByTestId('chief')).toHaveCount(1);
    await expect(answers.last().getByTestId('chief')).toBeVisible();
  };
  await page.goto(url);
  await expect(page.locator('[data-turn-state="running"]')).toBeVisible();
  await check(['The report is ready.']);
  await page.getByText('Continue reply').click();
  await check(['The report is ready.', 'Read the summary.']);
  await page.getByText('Finish turn').click();
  await expect(page.locator('[data-turn-state="ended"]')).toBeVisible();
  await check(['The report is ready.', 'Read the summary.']);
  await page.goto(url + '&history');
  await expect(page.locator('[data-turn-state="ended"]')).toBeVisible();
  await check(['The report is ready.']);
});
