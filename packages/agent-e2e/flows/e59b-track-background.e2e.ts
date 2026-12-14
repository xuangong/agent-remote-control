// E59b, Window mode's Track lane says background work as the rest of the app does (`conversation-column.md` V28, item 110): the real page, Relay and
// Controller with a scripted provider. The person works in Chief's Window and tracks Tracker, which no Window shows, so the page follows Tracker through
// its activity-only channel (`agent_activity`), not a conversation. Tracker's CLI starts a background command while it is idle: the tracked row and the
// Track counts say "Running in the background", never "Ready"; when the command ends the row reads "Ready" again. At a desktop and a phone viewport;
// `E2E_BROWSER=webkit` runs both in WebKit.
import type { Browser, Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { launchBrowser, openPage, type PageOptions } from './browser.js';
import { waitForEntries } from './page.js';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const variants: Array<[string, PageOptions]> = [
  ['desktop 1280x800', { viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' }],
  ['phone 390x844', { viewport: { width: 390, height: 844 }, mobile: true, serviceWorkers: 'block' }],
];

/** The Track panel's row of a session, opening the panel first. */
async function trackedRow(page: Page, title: string) {
  const panel = page.locator('.lab-launcher-track, .lab-sidebar-shortcut-track, .lab-tracking-floating').filter({ has: page.locator('.lab-tracked-list') });
  if (!await panel.first().isVisible().catch(() => false)) await page.getByRole('button', { name: 'Tracked sessions', exact: true }).first().click();
  return page.locator('.lab-tracked-list .lab-tracked-row:visible').filter({ hasText: title }).first();
}

describe.each(variants)('E59b at %s', (_name, view) => {
  let stack: Stack;
  beforeAll(async () => {
    stack = await startStack({ background: true, sessions: {
      chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
    } });
  });
  afterAll(async () => { await stack?.close(); });

  it('E59b: a tracked session whose CLI runs background work while idle reads "Running in the background" in Track, and "Ready" once it ends', async () => {
    const { context, page } = await openPage(browser, stack.sessionUrl('chief'), view);
    try {
      await waitForEntries(page, 2);
      // Tracker is a favorite the person tracks: saved to favorites at the Relay, and tracked on this device.
      const { basePath } = await (await context.request.get(`${stack.origin}/auth/status`)).json() as { basePath: string };
      const favorites = `${stack.origin}${basePath}v1/favorites`;
      const { revision } = await (await context.request.get(favorites)).json() as { revision: number };
      const session = { hostId: stack.hostId, providerId: stack.provider.providerId, nativeSessionId: 'tracker', title: 'Tracker' };
      const saved = await context.request.post(favorites, { headers: { origin: stack.origin }, data: { revision, type: 'save-session', session, folderId: null } });
      expect(saved.ok()).toBe(true);
      await page.evaluate(({ key, session }) => {
        localStorage.setItem('agent-remote:track-view', 'true');
        localStorage.setItem(key, JSON.stringify([{ ...session, starredAt: Date.now() }]));
      }, { key: `agent-remote-tracking:${stack.origin}${basePath}`, session });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitForEntries(page, 2);

      const row = await trackedRow(page, 'Tracker');
      // The row's second line: the state, then where it runs.
      const words = async () => (await row.locator('small.agent-session-title').textContent())?.split(' · ')[0];
      await expect.poll(words, { timeout: 30_000 }).toBe('Ready');

      // Its CLI starts a background command while its turn is over: Track says so, with the shared states' one rule.
      stack.provider.startBackground('tracker', { id: 'watch', title: 'tail -f deploy.log', kind: 'monitor' });
      await expect.poll(words, { timeout: 30_000 }).toBe('Running in the background');
      expect(await row.locator('small.agent-session-title').getAttribute('data-session-status')).toBe('background');

      // The command ends: Tracker is ready again.
      stack.provider.endBackground('tracker', 'watch', 'completed');
      await expect.poll(words, { timeout: 30_000 }).toBe('Ready');
    } finally { await context.close(); }
  }, 120_000);
});
