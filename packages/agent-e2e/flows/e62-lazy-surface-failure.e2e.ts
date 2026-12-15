// E62 (item 118): the surfaces a person opens load their code on demand. On the built app with its own service worker, a chunk that
// does not arrive fails only its own surface, with an inline Retry, while the page around it keeps working; Retry then opens it. On a
// slow network the surface's code is loaded before the person opens it (idle after the first rows, or on intent), so it opens at once,
// and one still on its way says so in its own frame instead of leaving the screen blank. Desktop and phone; Chromium and WebKit.
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { launchBrowser, openPageIn, resetWindows } from './browser.js';
import { waitForEntries } from './page.js';

let stack: Stack; let browser: Browser;
const history = [{ role: 'user' as const, text: 'Hello there' }, { role: 'assistant' as const, text: 'Hi, how can I help' }];

beforeAll(async () => {
  stack = await startStack({ sessions: { chat: { title: 'Chat', history } } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

const PALETTE_CHUNK = /\/assets\/CommandPalette-[\w-]+\.js/;
const SEARCH_CHUNK = /\/assets\/TimelineSearch-[\w-]+\.js/;

type Layout = 'desktop' | 'phone';

/**
 * A fresh signed-in context whose routes `prepare` sets before the first page loads, so the page's first chunks already take them; the
 * app's service worker is allowed, as in the product. A desktop opens the chat; a phone opens its chat list, where its Search is.
 */
async function openWith<Routes>(layout: Layout, prepare: (context: BrowserContext) => Promise<Routes>) {
  const context = await browser.newContext({ ...(layout === 'phone' ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 800 } }),
    serviceWorkers: 'allow' });
  const chat = stack.sessionUrl('chat'), origin = new URL(chat).origin;
  await resetWindows(context, origin);
  const routes = await prepare(context);
  // The chat opened once, so the Window lists it; a phone then starts from its chat list.
  const opened = await openPageIn(context, chat);
  await waitForEntries(opened.page, 2);
  if (layout === 'phone') {
    await opened.page.goto(origin + '/', { waitUntil: 'domcontentloaded' });
    await opened.page.locator('.lab-bot-row').first().waitFor();
  }
  return { context, routes, page: opened.page };
}

/** Makes every request for a chunk matching `chunk` fail at the network until the returned function lets them through. */
async function blockChunk(context: BrowserContext, chunk: RegExp): Promise<() => Promise<void>> {
  const matches = (url: URL) => chunk.test(url.pathname);
  const handler = (route: Parameters<Parameters<BrowserContext['route']>[1]>[0]) => route.abort('connectionfailed');
  await context.route(matches, handler);
  return () => context.unroute(matches, handler);
}

const failure = (page: Page) => page.locator('.agent-surface-waiting[data-failed]');
const retry = (page: Page) => failure(page).getByRole('button', { name: 'Retry', exact: true });
const paletteBox = (page: Page) => page.getByRole('combobox');
/** The Search of the desktop's rail or of the phone's chat list. */
const openPalette = (page: Page) => page.locator('button[aria-label="Search"]:visible').first().click();
/** The conversation's own search, from its keyboard shortcut in the conversation. */
async function openConversationSearch(page: Page): Promise<void> {
  await page.locator('.agent-timeline-entry', { hasText: 'Hi, how can I help' }).first().click();
  await page.keyboard.press('ControlOrMeta+f');
}
const conversationSearchBox = (page: Page) => page.locator('.agent-session-search input[type="search"]').first();

/** The page still works around a failed surface: a desktop's composer takes text; a phone opens its chat from the list. */
async function expectUsable(page: Page, layout: Layout): Promise<void> {
  if (layout === 'phone') {
    await page.locator('.lab-bot-row').first().click();
    await waitForEntries(page, 2);
    return;
  }
  expect(await page.locator('.agent-timeline-entry', { hasText: 'Hi, how can I help' }).count()).toBeGreaterThan(0);
  const input = page.locator('[data-testid="prompt-input"]').first();
  await input.click();
  await page.keyboard.type('still here');
  await expect.poll(() => input.textContent()).toContain('still here');
}

for (const layout of ['desktop', 'phone'] as const) {
  it(`E62 ${layout}: a palette whose chunk fails leaves the page usable, and Retry opens it`, async () => {
    const { context, page, routes: unblock } = await openWith(layout, context => blockChunk(context, PALETTE_CHUNK));
    try {
      await openPalette(page);
      await failure(page).waitFor({ timeout: 15_000 });
      expect(await failure(page).getAttribute('data-frame')).toBe('overlay');
      expect(await failure(page).getByRole('alert').textContent()).toContain('did not load');
      // The page works while the failure shows. On a phone that means opening another chat, which closes the palette with its failure,
      // so the phone returns to its chat list and asks for the palette again.
      await expectUsable(page, layout);
      if (layout === 'phone') {
        await expect.poll(() => failure(page).count()).toBe(0);
        await page.goBack();
        await openPalette(page);
        await failure(page).waitFor({ timeout: 15_000 });
      } else expect(await failure(page).count()).toBe(1);
      await unblock();
      await retry(page).click();
      await paletteBox(page).waitFor({ timeout: 10_000 });
      expect(await failure(page).count()).toBe(0);
    } finally { await context.close(); }
  }, 90_000);
}

it('E62 desktop: a conversation search whose chunk fails leaves the conversation usable, and Retry opens it', async () => {
  const { context, page, routes: unblock } = await openWith('desktop', context => blockChunk(context, SEARCH_CHUNK));
  try {
    await openConversationSearch(page);
    await failure(page).waitFor({ timeout: 15_000 });
    await expectUsable(page, 'desktop');
    await unblock();
    await retry(page).click();
    await conversationSearchBox(page).waitFor({ timeout: 10_000 });
    expect(await failure(page).count()).toBe(0);
  } finally { await context.close(); }
}, 90_000);

/** Answers each of the app's chunks `ms` late, as a slow 3G link does (about 400 ms of latency and a few hundred kbit/s for a chunk). */
const slowChunks = (context: BrowserContext, ms: number) =>
  context.route(url => url.pathname.startsWith('/assets/'), async route => { await new Promise(resolve => setTimeout(resolve, ms)); await route.continue(); });

for (const layout of ['desktop', 'phone'] as const) {
  it(`E62 ${layout}: on a slow network the palette's code is loaded before it opens, so it opens at once`, async () => {
    const { context, page } = await openWith(layout, context => slowChunks(context, 1_200));
    try {
      // The page loads the palette when idle after its first rows, before anyone opens it.
      await page.waitForFunction(() => performance.getEntriesByType('resource').some(entry => /\/assets\/CommandPalette-/.test(entry.name) && (entry as PerformanceResourceTiming).responseEnd > 0),
        undefined, { timeout: 30_000 });
      const opened = Date.now();
      await openPalette(page);
      await paletteBox(page).waitFor({ timeout: 5_000 });
      const openMs = Date.now() - opened;
      process.stderr.write(`E62 (${process.env.E2E_BROWSER ?? 'chromium'}, ${layout}, chunks 1200 ms late): the palette opened ${openMs} ms after the tap\n`);
      expect(openMs).toBeLessThan(1_000);
    } finally { await context.close(); }
  }, 90_000);
}

it('E62 desktop: a palette still on its way says it is loading in its own frame, then opens', async () => {
  let releasePalette!: () => void;
  const paletteHeld = new Promise<void>(resolve => { releasePalette = resolve; });
  const { context, page } = await openWith('desktop', context => context.route(url => PALETTE_CHUNK.test(url.pathname), async route => { await paletteHeld; await route.continue(); }));
  try {
    await openPalette(page);
    const pending = page.locator('.agent-surface-waiting[data-frame="overlay"] .agent-surface-pending');
    await pending.waitFor({ timeout: 5_000 });
    expect(await pending.getAttribute('role')).toBe('status');
    expect(await page.locator('.agent-timeline-entry').count()).toBeGreaterThan(0);
    releasePalette();
    await paletteBox(page).waitFor({ timeout: 10_000 });
    expect(await pending.count()).toBe(0);
  } finally { releasePalette(); await context.close(); }
}, 90_000);
