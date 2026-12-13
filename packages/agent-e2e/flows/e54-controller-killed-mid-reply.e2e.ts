// E54, a Controller killed while a reply streams (smoke M2, item 95): its CLI outlives it and holds the session for a moment, so the page's
// first reattach is refused as owned by another native client. The page shows that, checks again by itself, and is live once the CLI ended:
// the person's next message goes through without a reload or a take-over.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { launchBrowser, openPage } from './browser.js';
import { send, showsText, waitForEntries } from './page.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  // The page reads the session through the Controller, not from the Relay's journal: the reattach is what the CLI refuses.
  stack = await startStack({ providerId: 'claude', displayName: 'Claude Code', smartReading: false,
    turns: text => text.includes('Tell the lighthouse story.') ? [{ reply: 'The keeper climbed the stairs at dusk and lit the lamp. QUARTZ', streamMs: 60_000 }] : undefined,
    sessions: { work: { title: 'Work', history: [{ role: 'user', text: 'Start' }, { role: 'assistant', text: 'Started' }] } } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

const composer = (page: import('@playwright/test').Page) => page.getByRole('textbox', { name: 'Message', exact: true });

it('E54: after the Controller dies mid-reply and its CLI holds the session for a moment, the page comes back by itself and the next message goes through', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('work'));
  await waitForEntries(page, 2);
  await send(page, 'Tell the lighthouse story.');
  // The reply is streaming: its first piece is on the page.
  await showsText(page, 'The keeper climbed');

  // The Controller dies; the CLI it started does not, and holds the session when the Controller is back.
  stack.provider.cliOutlivesController('work');
  await stack.stopController();
  await stack.startController();
  await showsText(page, 'controlled by another');

  // The CLI ends by itself. Nobody reloads or takes control: the page finds the session free and is live again.
  stack.provider.cliOutsideEnds('work');
  await expect.poll(() => composer(page).isEditable(), { timeout: 15_000 }).toBe(true);
  await send(page, 'Reply with AFTER.');
  await showsText(page, 'Echo: Reply with AFTER.');
  expect(await page.locator('.agent-message-user', { hasText: 'Reply with AFTER.' }).count()).toBe(1);
  await context.close();
});
