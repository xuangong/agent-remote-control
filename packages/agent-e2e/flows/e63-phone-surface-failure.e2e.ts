// E63 (item 118): on a phone, a surface whose chunk does not arrive fails where it would have opened. For every surface a phone opens,
// on the built app with its own service worker: its chunk is blocked, the surface is opened the way a person opens it, its Retry and Close
// are tapped (a tap lands only on a control nothing covers), and the person then switches chats through the tab bar, which the failure
// must neither cover nor block. Chromium and WebKit (`E2E_BROWSER=webkit`).
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { launchBrowser, openPageIn, resetWindows } from './browser.js';
import { waitForEntries } from './page.js';

let stack: Stack; let browser: Browser;

beforeAll(async () => {
  stack = await startStack({ sessions: {
    chat: { title: 'Chat', history: [{ role: 'user', text: 'Hello there' }, { role: 'assistant', text: 'See [notes](/repo/notes.md) and ![shot](/repo/shot.png)' }] },
  } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

/** Where a surface opens: the chat list (Bot mode's Chats) or the chat itself. */
type Start = 'list' | 'chat';
interface PhoneSurface { readonly name: string; readonly chunk: RegExp; readonly start: Start; open(page: Page): Promise<void>; readonly frame: 'overlay' | 'inline' }

const chunk = (name: string) => new RegExp(`/assets/${name}-[\\w-]+\\.js`);
const sessionActions = async (page: Page, label: string) => {
  await page.getByRole('button', { name: 'More session actions', exact: true }).tap();
  await page.getByRole('button', { name: label, exact: true }).tap();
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
  { name: 'the image viewer', chunk: chunk('FilePreview'), start: 'chat', frame: 'overlay', open: page => page.getByRole('button', { name: 'Open image: shot' }).tap() },
  { name: 'the file viewer', chunk: chunk('FilePreview'), start: 'chat', frame: 'overlay', open: page => page.getByRole('button', { name: 'notes', exact: true }).tap() },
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

/** The tab bar still switches chats: Chats shows the chat list, and a chat in it opens with its rows. */
async function switchChats(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Chats', exact: true }).tap();
  await page.locator('.lab-bot-row:visible').first().tap();
  await page.locator('.agent-timeline-entry:visible', { hasText: 'Hello there' }).first().waitFor({ timeout: 15_000 });
}

for (const surface of SURFACES) {
  it(`E63 phone: ${surface.name} whose chunk fails keeps its Retry and Close reachable, and the tab bar still switches chats`, async () => {
    const { context, page } = await openPhone(surface.chunk, surface.start);
    try {
      await surface.open(page);
      await failure(page).waitFor({ timeout: 15_000 });
      expect(await failure(page).getAttribute('data-frame')).toBe(surface.frame);
      // Retry is tapped (a tap needs the control on top where it is), fails again while the chunk stays blocked, and says so again.
      await failure(page).getByRole('button', { name: 'Retry', exact: true }).tap();
      await failure(page).getByRole('alert').waitFor();
      if (surface.frame === 'overlay') {
        // The failure is a dialog where the surface would have opened, in the top layer, so nothing on the page covers its controls.
        expect(await page.evaluate(() => [...document.querySelectorAll('.agent-surface-waiting[data-failed]')].map(node => `${node.tagName} open=${(node as HTMLDialogElement).open} modal=${node.matches(':modal')}`))).toEqual(['DIALOG open=true modal=true']);
        await failure(page).getByRole('button', { name: 'Close', exact: true }).tap();
        await expect.poll(() => failure(page).count()).toBe(0);
      } else {
        // An inline failure sits in the surface's own place and leaves the tab bar uncovered.
        const box = (await failure(page).boundingBox())!, tabs = (await page.getByRole('button', { name: 'Chats', exact: true }).boundingBox())!;
        expect(box.y + box.height <= tabs.y || box.y >= tabs.y + tabs.height).toBe(true);
      }
      await switchChats(page);
    } finally { await context.close(); }
  }, 90_000);
}
