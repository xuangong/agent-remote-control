// E45: a Relay reset mid-session is not felt. The hosted Relay's one object restarts a few times a day (each deploy, and the platform's
// own restarts, O76) and every socket closes at once. The bot's page keeps showing its conversation and no connection word, the
// Controller is back within a few seconds, and a turn that was running when the Relay went away still reaches the page. The flow also
// times how long the page says "Syncing…" when it opens a conversation, returns to it, loses its sockets and lives through the reset.
// Desktop viewport; `E2E_BROWSER=webkit` runs it in WebKit.
import type { Browser, Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { team } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';
import { showsText } from './page.js';

/** How long the page may take to have its sockets back once the Relay listens again. */
const RECONNECT_MS = 3_000;
/** How long the page may say "Syncing…" after its sockets drop or the Relay resets, on this machine's stack. */
const SYNCING_MS = 1_000;

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true,
    turns: text => text.includes('Run the long job.') ? [{ tool: 'Bash', input: 'make all', output: 'built', ms: 3_000 }, { reply: 'Long job done.' }] : undefined,
    sessions: {
      chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
    } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

/** Records, from before the first paint, every span the bot's header says "Syncing…": when it began and how long it lasted. */
async function watchSync(page: Page) {
  await page.addInitScript(() => {
    const spans: Array<{ at: number; ms?: number }> = [];
    (window as unknown as { __syncSpans: typeof spans }).__syncSpans = spans;
    const look = () => {
      const syncing = document.querySelector('[data-sync="syncing"]') !== null, open = spans.at(-1);
      if (syncing && (!open || open.ms !== undefined)) spans.push({ at: performance.now() });
      else if (!syncing && open && open.ms === undefined) open.ms = Math.round(performance.now() - open.at);
    };
    new MutationObserver(look).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-sync'] });
  });
  const spans = () => page.evaluate(() => (window as unknown as { __syncSpans: Array<{ at: number; ms?: number }> }).__syncSpans.map(span => ({ ...span })));
  let mark = 0;
  return {
    /** The total time the page said "Syncing…" since the last call, and whether it still does. */
    async since() { const all = await spans(); const recent = all.slice(mark); mark = all.length; return { ms: recent.reduce((sum, span) => sum + (span.ms ?? 0), 0), open: recent.some(span => span.ms === undefined) }; },
  };
}
async function send(page: Page, text: string): Promise<void> {
  await page.locator('.lab-bot-conversation [data-testid="prompt-input"]').first().click();
  await page.keyboard.type(text);
  await page.locator('.lab-bot-conversation [data-testid="prompt-submit"]').first().click();
}
const openBot = (page: Page, name: string) => page.locator('.lab-bot-row:visible', { hasText: name }).first().click();

it('E45: a turn running through a Relay reset reaches the page, which keeps its rows and shows no connection word', async () => {
  const { context, page, sockets, words } = await openPage(browser, stack.origin + '/?mode=bot', { viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  await team(stack, context);
  const sync = await watchSync(page);
  await page.goto(stack.origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
  const timings: Record<string, number> = {};

  await openBot(page, 'Chief');
  await showsText(page, 'Chief is ready.');
  await expect.poll(async () => (await sync.since()).open, { timeout: 20_000 }).toBe(false);
  timings.openSyncingMs = (await sync.since()).ms;

  // Another bot and back: what Chief held comes back.
  await openBot(page, 'Tracker');
  await showsText(page, 'Tracker is ready.');
  await openBot(page, 'Chief');
  await showsText(page, 'Chief is ready.');
  await page.waitForTimeout(300);
  timings.returnSyncingMs = (await sync.since()).ms;

  // Every socket drops, as on a network change.
  await sockets.recoveredFrom(async () => { await sockets.drop(); });
  await page.waitForTimeout(300);
  timings.dropSyncingMs = (await sync.since()).ms;

  // A turn runs; the Relay resets in its middle.
  await send(page, 'Run the long job.');
  await expect.poll(() => stack.provider.session('chief')?.isRunning(), { timeout: 20_000 }).toBe(true);
  let blank = 0;
  const watching = setInterval(() => { void page.evaluate(() => document.body.innerText.includes('Chief is ready.')).then(shown => { if (!shown) blank++; }, () => undefined); }, 50);
  const resetAt = Date.now();
  await sockets.recoveredFrom(() => stack.restartRelay());
  timings.resetReconnectMs = Date.now() - resetAt;
  await showsText(page, 'Long job done.');
  timings.resetTurnShownMs = Date.now() - resetAt;
  clearInterval(watching);
  await page.waitForTimeout(300);
  timings.resetSyncingMs = (await sync.since()).ms;

  expect(blank).toBe(0);
  expect(await words.seen()).toEqual([]);
  expect(timings.resetReconnectMs).toBeLessThan(RECONNECT_MS);
  // A conversation the page already holds never waits on "Syncing…" for messages it knows.
  expect(timings.returnSyncingMs).toBe(0);
  expect(timings.dropSyncingMs).toBeLessThan(SYNCING_MS);
  expect(timings.resetSyncingMs).toBeLessThan(SYNCING_MS);
  // The conversation goes on as before.
  await send(page, 'after the reset');
  await showsText(page, 'Echo: after the reset');

  // The Controller is away for a few seconds, as when it updates itself, and the page goes to another bot and back meanwhile.
  await stack.stopController();
  await openBot(page, 'Tracker');
  await page.waitForTimeout(3_000);
  await openBot(page, 'Chief');
  await showsText(page, 'Chief is ready.');
  const backAt = Date.now();
  await stack.startController();
  await expect.poll(async () => (await sync.since()).open, { timeout: 20_000 }).toBe(false);
  timings.controllerBackSyncedMs = Date.now() - backAt;
  timings.controllerAwaySyncingMs = (await sync.since()).ms;
  console.log(JSON.stringify({ flow: 'E45', ...timings }));
  await context.close();
});
