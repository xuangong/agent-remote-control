// E63 (item 118): on a phone, a surface whose chunk does not arrive fails where it would have opened. For every surface a phone opens,
// on the built app with its own service worker: its chunk is blocked, the surface is opened the way a person opens it, its Retry and Close
// are tapped (a tap lands only on a control nothing covers), and the person then switches chats through the tab bar, which the failure
// must neither cover nor block. Chromium and WebKit (`E2E_BROWSER=webkit`).
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { launchBrowser, openPageIn, resetWindows } from './browser.js';
import { waitForEntries } from './page.js';

let stack: Stack; let browser: Browser;

/**
 * Each surface runs on a Relay of its own: the Relay allows a person 60 control requests a minute (gateway.ts), and nine surfaces that
 * each open the app on one account reach it within the file and fail on a 429 that is no part of the surface's behaviour.
 */
const startChats = () => startStack({ sessions: {
    chat: { title: 'Chat', history: [{ role: 'user', text: 'Hello there' }, { role: 'assistant', text: 'See [notes](/repo/notes.md) and ![shot](/repo/shot.png)' }] },
    other: { title: 'Other', history: [{ role: 'user', text: 'Other hello' }, { role: 'assistant', text: 'Other answer' }] },
  } });

beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

/** Where a surface opens: the chat list (Bot mode's Chats) or the chat itself. */
type Start = 'list' | 'chat';
interface PhoneSurface {
  readonly name: string; readonly chunk: RegExp; readonly start: Start; open(page: Page): Promise<void>; readonly frame: 'overlay' | 'inline';
  /** What the person tapped in the conversation to open it, which the failure must leave in sight (IM audit, item 118's phone placement). */
  tapped?(page: Page): Locator;
}

const chunk = (name: string) => new RegExp(`/assets/${name}-[\\w-]+\\.js`);
const sessionActions = async (page: Page, label: string) => {
  const action = page.getByRole('button', { name: label, exact: true });
  // The menu stays open after an action that opens a dialog of its own, as Share does.
  if (!await action.isVisible()) await page.getByRole('button', { name: 'More session actions', exact: true }).tap();
  await action.tap();
};
const SURFACES: readonly PhoneSurface[] = [
  { name: 'the palette', chunk: chunk('CommandPalette'), start: 'list', frame: 'overlay', open: page => page.getByRole('button', { name: 'Search', exact: true }).tap() },
  { name: 'the shortcuts', chunk: chunk('ShortcutsSheet'), start: 'list', frame: 'overlay', open: async page => {
    await page.getByRole('button', { name: 'Search', exact: true }).tap();
    await page.getByRole('combobox').fill('shortcuts');
    await page.getByRole('option', { name: /Keyboard shortcuts/ }).first().tap();
  } },
  { name: 'the new assistant sheet', chunk: chunk('NewBotSheet'), start: 'list', frame: 'overlay', open: async page => {
    await page.getByRole('button', { name: 'Add', exact: true }).tap();
    await page.getByRole('menuitem', { name: 'New assistant' }).or(page.getByRole('button', { name: 'New assistant', exact: true })).first().tap();
  } },
  { name: 'a group sheet', chunk: chunk('GroupSheets'), start: 'list', frame: 'overlay', open: async page => {
    await page.getByRole('button', { name: 'Add', exact: true }).tap();
    await page.getByRole('menuitem', { name: 'New group' }).or(page.getByRole('button', { name: 'New group', exact: true })).first().tap();
  } },
  { name: 'the share dialog', chunk: chunk('SessionTransferDialog'), start: 'chat', frame: 'overlay', open: page => sessionActions(page, 'Share session link') },
  { name: 'the assistant details', chunk: chunk('AssistantDetails'), start: 'chat', frame: 'overlay', open: page => page.getByRole('button', { name: /^Details of / }).first().tap() },
  // An image in a message opens in the file viewer, as a file of its session does.
  { name: 'the image viewer', chunk: chunk('FilePreview'), start: 'chat', frame: 'overlay', open: page => page.getByRole('button', { name: 'Open image: shot' }).tap(),
    tapped: page => page.getByRole('button', { name: 'Open image: shot' }) },
  { name: 'the file viewer', chunk: chunk('FilePreview'), start: 'chat', frame: 'overlay', open: page => page.getByRole('button', { name: 'notes', exact: true }).tap(),
    tapped: page => page.getByRole('button', { name: 'notes', exact: true }) },
  { name: 'the conversation search', chunk: chunk('TimelineSearch'), start: 'chat', frame: 'inline', open: page => sessionActions(page, 'Search this session') },
];

/** A phone (390 x 844, touch) whose routes block `blocked` before the first page loads; it opened the chat once, then starts at `start`. */
async function openPhone(blocked: RegExp, start: Start): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'allow' });
  const chat = stack.sessionUrl('chat'), origin = new URL(chat).origin;
  await resetWindows(context, origin);
  await context.route(url => blocked.test(url.pathname), route => route.abort('connectionfailed'));
  const { page } = await openPageIn(context, chat);
  await waitForEntries(page, 2);
  if (start === 'list') {
    await page.goto(origin + '/', { waitUntil: 'domcontentloaded' });
    await page.locator('.lab-bot-row').first().waitFor();
  }
  return { context, page };
}

const failure = (page: Page) => page.locator('.agent-surface-waiting[data-failed]');
const tabBar = (page: Page) => page.locator('nav.lab-tab-bar');

/** The failure is the surface's, not the page's: not modal, inside the screen, and clear of the tab bar. */
async function expectBelongsToSurface(page: Page): Promise<void> {
  expect(await failure(page).evaluate(node => !(node instanceof HTMLDialogElement) && node.getAttribute('aria-modal') !== 'true' && !node.matches(':modal'))).toBe(true);
  const card = (await failure(page).boundingBox())!, bar = (await tabBar(page).boundingBox())!, view = page.viewportSize()!;
  expect(card.y >= 0 && card.y + card.height <= view.height).toBe(true);
  expect(card.y + card.height <= bar.y + 0.5).toBe(true);
}

/** A failure opened from a chat covers neither the composer nor what the person tapped: the latest lines stay readable and writable. */
async function expectChatInSight(page: Page, surface: PhoneSurface): Promise<void> {
  if (surface.start !== 'chat' || surface.frame !== 'overlay') return;
  const card = (await failure(page).boundingBox())!;
  const covers = (box: { x: number; y: number; width: number; height: number } | null) => !!box
    && box.x < card.x + card.width && card.x < box.x + box.width && box.y < card.y + card.height && card.y < box.y + box.height;
  expect(covers(await page.locator('.lab-composer-input-shell:visible').first().boundingBox())).toBe(false);
  if (surface.tapped) expect(covers(await surface.tapped(page).boundingBox())).toBe(false);
}

/** The tab bar switches chats while the failure shows: Chats shows the chat list, and another chat in it, Other, opens with its rows. */
async function switchChats(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Chats', exact: true }).tap();
  const other = page.locator('.lab-bot-row:visible').and(page.getByRole('button', { name: /^Other · / }));
  if (!await other.first().isVisible()) await page.getByText('Other sessions', { exact: true }).first().tap();
  await other.first().tap();
  await page.locator('.agent-timeline-entry:visible', { hasText: 'Other answer' }).first().waitFor({ timeout: 15_000 });
}

for (const surface of SURFACES) {
  it(`E63 phone: ${surface.name} whose chunk fails keeps its Retry and Close reachable, and the tab bar still switches chats`, async () => {
    stack = await startChats();
    const { context, page } = await openPhone(surface.chunk, surface.start);
    try {
      await surface.open(page);
      await failure(page).waitFor({ timeout: 15_000 });
      expect(await failure(page).getAttribute('data-frame')).toBe(surface.frame);
      await expectBelongsToSurface(page);
      await expectChatInSight(page, surface);
      // Retry is tapped (a tap needs the control on top where it is) and fails again while the chunk stays blocked. The failure stays where
      // it is throughout, the same element, saying it is trying again: the page records any change that leaves the screen without it.
      const before = await failure(page).elementHandle();
      await page.evaluate(() => {
        const gaps: string[] = [];
        const observer = new MutationObserver(() => { if (!document.querySelector('.agent-surface-waiting[data-failed]')) gaps.push('no failure on screen'); });
        observer.observe(document.body, { childList: true, subtree: true, attributes: true });
        Object.assign(window, { surfaceGaps: { gaps, stop: () => observer.disconnect() } });
      });
      await failure(page).getByRole('button', { name: 'Retry', exact: true }).tap();
      await page.locator('.agent-surface-waiting[data-failed]:not([data-retrying])').waitFor();
      expect(await page.evaluate(() => { const watch = (window as unknown as { surfaceGaps: { gaps: string[]; stop(): void } }).surfaceGaps; watch.stop(); return watch.gaps; })).toEqual([]);
      expect(await before!.evaluate(node => node.isConnected && node.hasAttribute('data-failed'))).toBe(true);
      await expectBelongsToSurface(page);
      if (surface.frame === 'overlay') {
        // Close closes it, as it would the surface; it opens again on the next attempt.
        await failure(page).getByRole('button', { name: 'Close', exact: true }).tap();
        await expect.poll(() => failure(page).count()).toBe(0);
        await surface.open(page);
        await failure(page).waitFor({ timeout: 15_000 });
      }
      // With the failure on screen, the tab bar switches chats, and the surface closes with the switch.
      await switchChats(page);
      await expect.poll(() => page.locator('.agent-surface-waiting[data-failed]:visible').count()).toBe(0);
    } finally { await context.close(); await stack.close(); }
  }, 90_000);
}
