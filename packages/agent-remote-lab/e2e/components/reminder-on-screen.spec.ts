// Component projects: webkit-desktop, webkit-mobile
import { expect, test, type Page } from '@playwright/test';

// No reminder of a chat the person is reading (IM audit N24, the tab case; push-notifications N11): while any visible tab or window of
// this browser shows the chat, no page reminds of it; once that page is hidden or closed, the reminder shows again. Two real tabs of one
// browser, each with the real notifier and the browser's own Web Locks; the registration is modelled, since a headless browser shows no
// notification.

const chatA = { hostId: 'host', providerId: 'codex', nativeSessionId: 'chat-a', title: 'Berry' };
const chatB = { hostId: 'host', providerId: 'codex', nativeSessionId: 'chat-b', title: 'Peach' };
const chatC = { hostId: 'host', providerId: 'codex', nativeSessionId: 'chat-c', title: 'Plum' };
type Chat = typeof chatA;

async function openTab(page: Page, shows: Chat) {
  await page.goto('/e2e/fixtures/orchard-primitives.html');
  await page.evaluate(async shows => {
    const notifications = '/src/kernel/session-notifications.ts';
    const { SessionAttentionNotifications } = await import(/* @vite-ignore */ notifications) as typeof import('../../src/kernel/session-notifications');
    const shown: string[] = [];
    class GrantedNotification { static permission = 'granted'; close() {} }
    Object.defineProperty(window, 'Notification', { value: GrantedNotification, configurable: true, writable: true });
    const registration = { showNotification: async (title: string) => { shown.push(title); }, getNotifications: async () => [] };
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistration: async () => registration } });
    // The page's visibility as the browser reports it; a test hides the page as switching to another tab or app does.
    let state: DocumentVisibilityState = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    const notifier = new SessionAttentionNotifications('reminder-on-screen', () => true, () => {});
    notifier.setOnScreen([shows]);
    Object.assign(window, {
      shown,
      hide: () => { state = 'hidden'; document.dispatchEvent(new Event('visibilitychange')); },
      show: () => { state = 'visible'; document.dispatchEvent(new Event('visibilitychange')); },
      remind: (chat: unknown, identity: string) => notifier.remind(chat as never, 'idle', identity),
    });
  }, shows);
}

const remind = (page: Page, chat: Chat, identity: string) => page.evaluate(([chat, identity]) => (window as unknown as { remind(chat: unknown, identity: string): Promise<void> }).remind(chat, identity), [chat, identity] as const);
const shown = (page: Page) => page.evaluate(() => [...(window as unknown as { shown: string[] }).shown]);
const setVisible = (page: Page, visible: boolean) => page.evaluate(visible => (window as unknown as { hide(): void; show(): void })[visible ? 'show' : 'hide'](), visible);

test('a chat shown in a visible tab is reminded of by no tab; hidden or closed, it is again', async ({ context }) => {
  const reading = await context.newPage(), other = await context.newPage();
  await openTab(reading, chatA);
  await openTab(other, chatB);
  // The other tab shows chat B; chat A's reply arrives while the first tab shows it.
  await expect.poll(async () => { await remind(other, chatA, 'reply-1'); return shown(other); }, { timeout: 2_000 }).toEqual([]);
  await remind(reading, chatA, 'reply-1');
  expect(await shown(reading)).toEqual([]);
  // A chat no visible tab shows is reminded of, once; one a tab shows, by none.
  await remind(other, chatC, 'reply-2');
  await remind(reading, chatC, 'reply-2');
  await remind(reading, chatB, 'reply-2b');
  expect([...await shown(other), ...await shown(reading)]).toEqual(['Plum finished']);
  // The person leaves the tab that shows chat A: its next reply reminds.
  await setVisible(reading, false);
  await expect.poll(async () => { await remind(other, chatA, `reply-3-${Date.now()}`); return (await shown(other)).filter(title => title === 'Berry finished').length; }, { timeout: 2_000 }).toBeGreaterThan(0);
  // Back on it, no reminder; then the tab is closed, and the reminder shows again.
  await setVisible(reading, true);
  const before = (await shown(other)).length;
  await expect.poll(async () => { await remind(other, chatA, `reply-4-${Date.now()}`); return (await shown(other)).length; }, { timeout: 2_000 }).toBe(before);
  await reading.close();
  await expect.poll(async () => { await remind(other, chatA, `reply-5-${Date.now()}`); return (await shown(other)).length; }, { timeout: 2_000 }).toBeGreaterThan(before);
});

test('a second window of the same browser that shows the chat keeps the first from reminding of it', async ({ context }) => {
  const first = await context.newPage();
  await openTab(first, chatB);
  // A window opened from the first, as the person opens the app again beside it.
  const [second] = await Promise.all([context.waitForEvent('page'), first.evaluate(() => { window.open('/e2e/fixtures/orchard-primitives.html', '_blank', 'popup'); })]);
  await second!.waitForLoadState();
  await openTab(second!, chatA);
  await expect.poll(async () => { await remind(first, chatA, 'reply-w1'); return shown(first); }, { timeout: 2_000 }).toEqual([]);
});
