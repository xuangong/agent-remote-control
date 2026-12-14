// Component projects: webkit-conversation
import { expect, test } from '@playwright/test';
import type { SessionAttentionNotifications } from '../../src/kernel/session-notifications';
import type { reminderNotification as ReminderNotification } from '../../src/app-shell/push-worker';

// One notification format everywhere (item 109): the page's own reminders show through the service worker registration, never as
// `new Notification`, and read exactly as the service worker shows the push of the same reminder. The registration is modelled (a
// development build registers no worker, and a headless browser shows no notification); the page's notifier and the worker's push
// format are the real modules.

type Shown = { title: string; options: NotificationOptions & { tag: string; data: { url: string; at: number; kind: string }; renotify?: boolean } };
type Fixture = { notifier: SessionAttentionNotifications; shown: Shown[]; constructed: number; push: Shown[] };
const session = { hostId: 'host', providerId: 'codex', nativeSessionId: 'native', title: 'Research' };

test('a page reminder goes through the registration in the push format, for an assistant and for a session outside any', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Desktop notifications');
  await page.goto('/e2e/fixtures/orchard-primitives.html');
  const fixture = await page.evaluateHandle(async session => {
    const notifications = '/src/kernel/session-notifications.ts', worker = '/src/app-shell/push-worker.ts';
    const { SessionAttentionNotifications } = await import(/* @vite-ignore */ notifications);
    const { reminderNotification } = await import(/* @vite-ignore */ worker) as { reminderNotification: typeof ReminderNotification };
    const fixture = { shown: [], constructed: 0, push: [] } as unknown as Fixture;
    class CountingNotification { static permission = 'granted'; constructor() { fixture.constructed += 1; } close() {} }
    Object.defineProperty(window, 'Notification', { value: CountingNotification, configurable: true, writable: true });
    const registration = {
      showNotification: async (title: string, options: Shown['options']) => { fixture.shown.push({ title, options }); },
      getNotifications: async () => [],
    };
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistration: async () => registration } });
    fixture.notifier = new SessionAttentionNotifications('format-e2e', () => true, () => {}, undefined, () => 'zh');
    // The same reminders as the Relay pushes them (a payload is its JSON), through the worker's own format, under the session's tag.
    const tag = 's2b1d6c8e5a0f3d97', encodePushReminder = JSON.stringify;
    fixture.push = [
      reminderNotification(encodePushReminder({ v: 1, kind: 'needs_you', name: 'Chief', locale: 'zh', url: '/?mode=bot&section=team&bot=chief', tag, at: 1, text: 'Deploy to production?' }), undefined),
      reminderNotification(encodePushReminder({ v: 1, kind: 'finished', name: 'Research', locale: 'zh', url: '/?host=host&provider=codex&session=native', tag, at: 1 }), undefined),
    ] as Shown[];
    return fixture;
  }, session);
  await fixture.evaluate((f, session) => {
    f.notifier.setReminderSenders(() => ({ name: 'Chief', text: 'Deploy to production?', url: '/?mode=bot&section=team&bot=chief' }));
    return f.notifier.remind(session, 'waiting', 'asks');
  }, session);
  // Outside any assistant the session speaks as its title and opens at its Window address.
  await fixture.evaluate((f, session) => {
    f.notifier.setReminderSenders(target => ({ name: target.title, url: `/?host=${target.hostId}&provider=${target.providerId}&session=${target.nativeSessionId}` }));
    return f.notifier.remind(session, 'idle', 'finished');
  }, session);
  const result = await fixture.evaluate(f => ({ constructed: f.constructed, shown: f.shown, push: f.push }));
  expect(result.constructed).toBe(0);
  // The session's tag is the one its pushes carry (`pushTag`, checked by the unit test); here only the format is compared.
  expect(result.shown.map(item => ({ ...item, options: { ...item.options, tag: 's2b1d6c8e5a0f3d97', data: { ...item.options.data, at: 1 } } }))).toEqual(result.push);
  expect(new Set(result.shown.map(item => item.options.tag)).size).toBe(1);
  expect(result.shown.map(item => item.title)).toEqual(['Chief 需要你', 'Research 做完了']);
  await fixture.evaluate(f => f.notifier.dispose());
});
