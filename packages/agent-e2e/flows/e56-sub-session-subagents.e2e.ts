// E56, a sub-session's own subagents (item 97): the real page, Relay and Controller with a scripted provider. A bot starts a sub-session with
// create_sub_session; the sub-session then starts a native subagent, as Claude Code's Task tool does. Opened from the bot's conversation, the
// sub-session shows that subagent's row in the same delegated-work fold a bot's main session has, and the row opens the subagent's own
// conversation. One rule for every conversation, at a desktop and a phone viewport; `E2E_BROWSER=webkit` runs both in WebKit.
import type { Browser, Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools, inputs, team } from './bot-team.js';
import { launchBrowser, openPage, type PageOptions } from './browser.js';
import { showsText } from './page.js';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const variants: Array<[string, PageOptions]> = [
  ['desktop 1280x800', { viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' }],
  ['phone 390x844', { viewport: { width: 390, height: 844 }, mobile: true, serviceWorkers: 'block' }],
];

/** Opens a row of a conversation's delegated-work fold, opening the fold first when it is closed. */
async function openDelegated(page: Page, row: string): Promise<void> {
  const target = page.locator(`.lab-bot-conversation:visible ${row}`).first();
  await target.waitFor({ state: 'attached', timeout: 20_000 });
  if (!await target.isVisible()) await page.locator('.lab-bot-conversation:visible details.agent-child-sessions > summary').first().click();
  await target.click();
}

describe.each(variants)('E56 at %s', (_name, view) => {
  let stack: Stack;
  beforeAll(async () => {
    stack = await startStack({ teams: true, tools: true, children: {}, turns: text => text.includes('Find the flaky test.') ? [{ reply: 'Probing the flaky test.' }] : undefined, sessions: {
      chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
    } });
  });
  afterAll(async () => { await stack?.close(); });

  it('E56: a sub-session shows the subagent it started as a row of its delegated work, and the row opens the subagent', async () => {
    const { context, page } = await openPage(browser, stack.sessionUrl('chief'), view);
    try {
      await team(stack, context);
      await hasTools(stack, 'chief');
      await stack.provider.useTool('chief', 'create_sub_session', { name: 'Flaky e2e', prompt: 'Find the flaky test.' });
      const worker = () => stack.provider.known().filter(id => id.includes('-new-')).at(-1);
      await expect.poll(worker, { timeout: 20_000 }).toBeDefined();
      await expect.poll(() => inputs(stack, 'chief').map(input => input.kind), { timeout: 30_000 }).toContain('done');
      // The sub-session starts a subagent of its own.
      stack.provider.startChild(worker()!, { id: 'probe', title: 'Probe the flaky test' });

      // The person opens Chief, then the sub-session from Chief's delegated work.
      await page.goto(stack.origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
      await page.locator('.lab-bot-row:visible', { hasText: 'Chief' }).first().click();
      await showsText(page, 'Chief is ready.');
      await openDelegated(page, '[data-sub-session-id]');
      await showsText(page, 'Probing the flaky test.');

      // The sub-session's conversation lists its subagent the way a main session does, and the row opens the subagent's own conversation.
      await openDelegated(page, '[data-child-session-id="probe"]');
      await showsText(page, 'Probe the flaky test is working.');
      await expect.poll(() => stack.provider.session('probe') !== undefined, { timeout: 20_000 }).toBe(true);
    } finally { await context.close(); }
  }, 120_000);
});
