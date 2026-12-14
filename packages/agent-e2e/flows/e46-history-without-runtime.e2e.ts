// E46, reading history never waits for a runtime (IM R1, host-warm-set W14 and W16). Chief is read once, so the Relay's journal holds its
// history; then its runtime is let go (warming off, the Controller restarted) and every later open of it takes 4 s, as a cold native resume
// does. A browser that has never shown Chief (no device store) opens it from the chat list: the Relay answers the attach without waiting for
// the Controller, the latest rows paint in under 1 s from the click while the resume still runs, and the header says the bot's presence
// (Online from the open, which wakes it, never Dormant on the way), never a runtime state. Smart reading is off, as on a Host whose owner never turned it
// on: a bot's main session is read from its journal whatever the switch says. Timed inside the page (`E46 timings`). Desktop and phone
// viewports; `E2E_BROWSER=webkit` runs it in WebKit.
import type { Browser, BrowserContext } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { team } from './bot-team.js';
import { launchBrowser, openPage, openPageIn, type PageOptions } from './browser.js';
import { numberedHistory, showsText } from './page.js';

const RESUME_MS = 4_000;
const FIRST_PAINT_BUDGET_MS = 1_000;
/** The Relay answers the attach of a journal-served session at once (a few ms here); a wait on the Controller, such as the 250 ms one it had, fails. */
const ATTACH_BUDGET_MS = 150;
let stack: Stack; let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

/** The runtime of every bot is let go and stays so: no warm set, a Controller that starts again, and a slow resume for the next open. */
async function letRuntimesGo(context: BrowserContext): Promise<void> {
  const status = await (await context.request.get(stack.origin + '/auth/status')).json() as { basePath: string };
  const off = await context.request.put(`${stack.origin}${status.basePath}v1/remote/hosts/${stack.hostId}/warm`, { headers: { origin: stack.origin }, data: { limit: 0 } });
  expect(off.ok()).toBe(true);
  await stack.stopController();
  await stack.startController();
  stack.provider.slowResume(RESUME_MS);
}

const variants: Array<[string, PageOptions]> = [
  ['desktop', { viewport: { width: 1440, height: 900 } }],
  ['phone 390x844', { viewport: { width: 390, height: 844 }, mobile: true }],
];

describe.each(variants)('E46 at %s', (name, view) => {
  beforeAll(async () => {
    stack = await startStack({ teams: true, smartReading: false, sessions: {
      chief: { title: 'Chief', history: [...numberedHistory(40), { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
    } });
  });
  afterAll(async () => { await stack?.close(); });

  it('E46: the first open of a dormant bot on a new device paints its history from the Relay in under 1 s', async () => {
    // Another device read Chief, so the Relay holds its history.
    const { context: other, page: reader } = await openPage(browser, stack.origin + '/?mode=bot', { ...view, serviceWorkers: 'block' });
    await team(stack, other);
    await reader.goto(stack.origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
    await reader.locator('.lab-bot-row:visible', { hasText: 'Chief' }).first().click();
    await showsText(reader, 'Chief is ready.');
    await sleep(2_500);
    await letRuntimesGo(other);
    await other.close();
    await sleep(1_500);
    const opensBefore = stack.provider.opens('chief');
    /** The scripted runtime Chief had before; a resume that finishes replaces it. */
    const away = stack.provider.session('chief');
    const resumed = () => stack.provider.session('chief') !== away;

    // A device that never showed Chief.
    const context = await browser.newContext({ viewport: view.viewport!, ...(view.mobile ? { isMobile: true, hasTouch: true } : {}), serviceWorkers: 'block' });
    try {
      await context.addInitScript(() => {
        const marks: Record<string, number> = {};
        const header: string[] = [];
        const look = () => {
          if (marks.row === undefined && [...document.querySelectorAll('.lab-bot-conversation .agent-timeline-entry')].some(node => (node as HTMLElement).offsetParent !== null)) marks.row = performance.now();
          const sentence = document.querySelector('.lab-bot-conversation .lab-assistant-sentence')?.textContent?.trim();
          if (sentence && header.at(-1) !== sentence) header.push(sentence);
        };
        new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
        (window as unknown as { __e46: unknown }).__e46 = { marks, header, now: () => performance.now() };
      });
      const { page } = await openPageIn(context, stack.origin + '/?mode=bot', view);
      const attaches: number[] = [];
      const sent = new Map<unknown, number>();
      page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/attach')) sent.set(request, Date.now()); });
      page.on('requestfinished', request => { const at = sent.get(request); if (at !== undefined) attaches.push(Date.now() - at); });
      const row = page.locator('.lab-bot-row:visible', { hasText: 'Chief' }).first();
      await row.waitFor();
      const clicked = await page.evaluate(() => (window as unknown as { __e46: { now(): number } }).__e46.now());
      await row.click();
      await page.waitForFunction(() => (window as unknown as { __e46: { marks: { row?: number } } }).__e46.marks.row !== undefined, undefined, { timeout: 15_000 });
      const firstRowMs = Math.round(await page.evaluate(() => (window as unknown as { __e46: { marks: { row: number } } }).__e46.marks.row) - clicked);
      // Painted while the runtime was still resuming: the rows came from the Relay, not from the runtime.
      expect(resumed()).toBe(false);
      await showsText(page, 'Chief is ready.');
      // The open asks the Controller to resume Chief; the header is read until the runtime is ready and a moment after.
      await expect.poll(() => stack.provider.opens('chief'), { timeout: 10_000 }).toBeGreaterThan(opensBefore);
      await expect.poll(resumed, { timeout: RESUME_MS + 10_000 }).toBe(true);
      const sentence = page.locator('.lab-bot-conversation .lab-assistant-sentence');
      await expect.poll(async () => (await sentence.textContent()) ?? '', { timeout: 10_000 }).toBe('Online');
      expect(await sentence.getAttribute('data-presence')).toBe('online');
      const header = await page.evaluate(() => (window as unknown as { __e46: { header: string[] } }).__e46.header);
      process.stderr.write(`E46 timings ${JSON.stringify({ browser: process.env.E2E_BROWSER ?? 'chromium', view: name, firstRowMs, attachMs: attaches, header, resumeMs: RESUME_MS })}\n`);
      expect(firstRowMs).toBeLessThan(FIRST_PAINT_BUDGET_MS);
      expect(attaches.length).toBeGreaterThan(0);
      expect(Math.max(...attaches)).toBeLessThan(ATTACH_BUDGET_MS);
      // The header speaks of the bot's presence: Online from the open, which wakes it, and never Dormant on the way; never a runtime or loading state (bot-presence P20).
      expect(header[0]).toBe('Online');
      expect(header).not.toContain('Dormant');
      expect(header.filter(words => /Preparing|Syncing|正在准备|正在同步/.test(words))).toEqual([]);
    } finally { await context.close(); }
  }, 60_000);

  it('E46: a bot a terminal holds opens on a new device with its history at once, read-only, with control on offer', async () => {
    await stack.provider.terminalTakes('chief');
    const context = await browser.newContext({ viewport: view.viewport!, ...(view.mobile ? { isMobile: true, hasTouch: true } : {}), serviceWorkers: 'block' });
    try {
      const { page } = await openPageIn(context, stack.origin + '/?mode=bot', view);
      await page.locator('.lab-bot-row:visible', { hasText: 'Chief' }).first().click();
      await showsText(page, 'Chief is ready.', 1_000);
      // The terminal's ownership reaches the page through its stream, not through the attach.
      await showsText(page, 'Read only');
      await expect.poll(() => page.getByRole('button', { name: 'Interrupt and take control', exact: true }).count()).toBe(1);
    } finally { await context.close(); }
  }, 30_000);
});
