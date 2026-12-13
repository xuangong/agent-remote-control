// Component projects: webkit-desktop, webkit-mobile
import { expect, test, type Locator } from '@playwright/test';

// The count on "Back to latest" (conversation-column): only messages that arrived after the latest one the reader saw are new.
// The Workbench fixture on builder states: 30 entries, an older page of 20 and a live entry that arrives with it; no Relay runs.
test.beforeEach(async ({ page }) => { await page.goto('/e2e/fixtures/workbench.html'); });

/** Scrolls as the reader's own gesture: a wheel event the hook takes for intent, then the scroll itself. */
const readBack = (timeline: Locator, top: number) => timeline.evaluate((node, by) => new Promise<void>(settled => {
  node.addEventListener('scroll', () => requestAnimationFrame(() => requestAnimationFrame(() => settled())), { once: true });
  node.dispatchEvent(new WheelEvent('wheel', { deltaY: -by, bubbles: true, cancelable: true }));
  node.scrollBy({ top: -by, behavior: 'instant' });
}), top);

test('counts on Back to latest only what arrived after the latest message read, never the older history loaded above', async ({ page }) => {
  const timeline = page.getByTestId('timeline');
  const latest = page.getByRole('button', { name: 'Back to latest' });
  await expect(timeline.locator('.agent-timeline-entry')).toHaveCount(30);
  await readBack(timeline, 500);
  await expect(latest).toBeVisible();
  await expect(page.locator('.lab-latest-count')).toHaveCount(0);
  // Reading up to the start loads the older page; it brings 20 older entries and one that arrived live.
  await readBack(timeline, 100_000);
  await expect(page.getByRole('button', { name: 'Complete history with live' })).toBeEnabled();
  await page.getByRole('button', { name: 'Complete history with live' }).click();
  await expect(timeline.locator('.agent-timeline-entry')).toHaveCount(51);
  await expect(page.locator('.lab-latest-count')).toHaveText('1');
  await expect(latest).toBeVisible();
});
