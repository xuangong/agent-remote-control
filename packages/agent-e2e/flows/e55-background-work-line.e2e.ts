// E55, background work in every conversation (`conversation-column.md` V22, item 97): the real page, Relay and Controller with a scripted provider
// whose sessions start and end background tasks, as Claude Code's background commands do. A bot starts a sub-session whose turn ends with a background
// command still running: the bot's delegated work reads the sub-session as working, and the sub-session's conversation says why with one line above
// its composer, which opens to the command, how long it has run and whether it ended. The bot's own conversation shows the same line for its own task.
// The line goes away when nothing runs. At a desktop and a phone viewport; `E2E_BROWSER=webkit` runs both in WebKit.
import type { Browser, Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools, inputs, team } from './bot-team.js';
import { launchBrowser, openPage, type PageOptions } from './browser.js';
import { botRow, showsText } from './page.js';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const variants: Array<[string, PageOptions]> = [
  ['desktop 1280x800', { viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' }],
  ['phone 390x844', { viewport: { width: 390, height: 844 }, mobile: true, serviceWorkers: 'block' }],
];
const PROBE = 'npx playwright test board-open --repeat-each 30';

const line = (page: Page) => page.locator('.lab-bot-conversation:visible .agent-background-line');
/** Opens a row of a conversation's delegated-work fold, opening the fold first when it is closed. */
async function openDelegated(page: Page, row: string): Promise<void> {
  const target = page.locator(`.lab-bot-conversation:visible ${row}`).first();
  await target.waitFor({ state: 'attached', timeout: 20_000 });
  if (!await target.isVisible()) await page.locator('.lab-bot-conversation:visible details.agent-child-sessions > summary').first().click();
  await target.click();
}

describe.each(variants)('E55 at %s', (_name, view) => {
  let stack: Stack;
  beforeAll(async () => {
    stack = await startStack({ teams: true, tools: true, background: true,
      turns: text => text.includes('Probe the flaky test.') ? [{ backgroundTask: { id: 'probe', title: PROBE } }, { reply: 'The probe runs in the background.' }] : undefined, sessions: {
        chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      } });
  });
  afterAll(async () => { await stack?.close(); });

  it('E55: a conversation whose CLI runs background work says so in one line that lists each task, and the line goes when the work ends', async () => {
    const { context, page } = await openPage(browser, stack.sessionUrl('chief'), view);
    try {
      await team(stack, context);
      await hasTools(stack, 'chief');
      await stack.provider.useTool('chief', 'create_sub_session', { name: 'Flaky e2e', prompt: 'Probe the flaky test.' });
      const worker = () => stack.provider.known().filter(id => id.includes('-new-')).at(-1);
      await expect.poll(worker, { timeout: 20_000 }).toBeDefined();
      await expect.poll(() => inputs(stack, 'chief').length, { timeout: 30_000 }).toBeGreaterThan(0);

      // Chief opens with no background work: no line.
      await page.goto(stack.origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
      await botRow(page, 'Chief').first().click();
      await showsText(page, 'Chief is ready.');
      expect(await line(page).count()).toBe(0);
      // Chief starts a background command of its own: its conversation counts it at once.
      stack.provider.startBackground('chief', { id: 'build', title: 'pnpm build --watch' });
      await expect.poll(() => line(page).locator('summary').textContent(), { timeout: 20_000 }).toBe('1 running in the background');

      // The sub-session's turn ended with its probe still running: Chief's delegated work reads it as working, and its conversation says why.
      const row = page.locator('.lab-bot-conversation:visible [data-sub-session-id]').first();
      await row.waitFor({ state: 'attached', timeout: 20_000 });
      if (!await row.isVisible()) await page.locator('.lab-bot-conversation:visible details.agent-child-sessions > summary').first().click();
      await expect.poll(() => row.textContent(), { timeout: 20_000 }).toContain('Working');
      await openDelegated(page, '[data-sub-session-id]');
      await showsText(page, 'The probe runs in the background.');
      await expect.poll(() => line(page).locator('summary').textContent(), { timeout: 20_000 }).toBe('1 running in the background');
      expect(await page.locator('.lab-bot-conversation:visible .agent-background-line').count()).toBe(1);
      await line(page).locator('summary').click();
      const probe = line(page).locator('[data-background-task="probe"]');
      await expect.poll(() => probe.textContent()).toContain(PROBE);
      expect(await probe.textContent()).toMatch(/Command · \d+ s · Running/);

      // A second task joins it; the first ends and stays listed as finished while the second runs; when the last ends the line goes.
      stack.provider.startBackground(worker()!, { id: 'watch', title: 'Watch the deploy log', kind: 'monitor' });
      await expect.poll(() => line(page).locator('summary').textContent(), { timeout: 20_000 }).toBe('2 running in the background');
      stack.provider.endBackground(worker()!, 'probe', 'completed');
      await expect.poll(() => line(page).locator('summary').textContent(), { timeout: 20_000 }).toBe('1 running in the background');
      await expect.poll(() => line(page).locator('[data-background-task="probe"]').textContent()).toContain('Finished');
      stack.provider.endBackground(worker()!, 'watch', 'stopped');
      const results = page.locator('.lab-bot-conversation:visible .agent-background-results');
      await expect.poll(() => results.locator('summary').textContent(), { timeout: 20_000 }).toBe('Background work · Stopped');
      await expect.poll(() => results.locator('[data-background-task="probe"]').textContent()).toContain('Finished');
      await expect.poll(() => line(page).count(), { timeout: 20_000 }).toBe(0);
    } finally { await context.close(); }
  }, 120_000);
});
