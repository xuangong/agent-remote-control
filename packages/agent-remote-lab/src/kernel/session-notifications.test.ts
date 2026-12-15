import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodePushReminder, pushTag } from '@orchardworks/agent-remote-protocol';
import { reminderNotification } from '../app-shell/push-worker.js';
import { SessionAttentionNotifications, type NotificationRegistration } from './session-notifications.js';
import { sessionKey } from './session-tree.js';
import type { SessionObservation } from './tracking-state.js';

const session = { hostId: 'host', providerId: 'codex', nativeSessionId: 'native', title: 'Research' };
const value = (activity: SessionObservation['activity'], seq: number, epoch = 'epoch'): SessionObservation => ({ connection: 'ready', activity, cursor: { epoch, seq } });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });
function setup() {
  const instances: { title: string; onclick?: () => void; close: ReturnType<typeof vi.fn>; options: NotificationOptions }[] = [];
  class FakeNotification {
    static permission = 'granted';
    close = vi.fn();
    constructor(readonly title: string, readonly options: NotificationOptions) { instances.push(this); }
  }
  vi.stubGlobal('Notification', FakeNotification);
  const open = vi.fn();
  const notifier = new SessionAttentionNotifications('workspace', () => true, open);
  return { notifier, open, instances, FakeNotification };
}
it('authorizes only eligible native identities while displayed identities remain routing hints', async () => {
  const { notifier, instances } = setup();
  const excluded = ['hidden', 'fallback', 'tracked', 'ask'].map(nativeSessionId => ({ ...session, nativeSessionId }));
  notifier.setEligible([session]); notifier.setDisplayed(excluded);
  for (const target of [session, ...excluded]) {
    await notifier.observe(target, value('running', 1));
    await notifier.observe(target, value('idle', 2));
    await notifier.observe(target, value('waiting', 3));
  }
  expect(instances).toHaveLength(2);
  expect(instances.map(item => item.title)).toEqual(['Research finished', 'Research needs you']);
  notifier.dispose();
});

it('does not say a turn finished while its background work runs, and says it once when the last of it ends (conversation-column V28)', async () => {
  const { notifier, instances } = setup();
  notifier.setEligible([session]);
  await notifier.observe(session, value('running', 1));
  await notifier.observe(session, value('background', 2));
  expect(instances).toHaveLength(0);
  await notifier.observe(session, value('idle', 3));
  expect(instances).toHaveLength(1);
  notifier.dispose();
});

it('starts fresh after leaving and reentering eligibility and closes stale notifications', async () => {
  const { notifier, instances, open } = setup();
  vi.spyOn(window, 'focus').mockImplementation(() => {});
  notifier.setEligible([session]);
  await notifier.observe(session, value('running', 1));
  await notifier.observe(session, value('waiting', 2));
  notifier.setEligible([]);
  expect(instances[0]!.close).toHaveBeenCalledOnce();
  instances[0]!.onclick!(); expect(open).not.toHaveBeenCalled();
  await notifier.observe(session, value('running', 3));
  notifier.setEligible([session]);
  await notifier.observe(session, value('idle', 4));
  expect(instances).toHaveLength(1);
  await notifier.observe(session, value('running', 5));
  await notifier.observe(session, value('idle', 6));
  expect(instances).toHaveLength(2);
  notifier.dispose();
});

it('retains a delivered Window history target while fencing new delivery after eligibility removal', async () => {
  const { instances } = setup();
  const open = vi.fn(), lifetime = {};
  const notifier = new SessionAttentionNotifications('window-history', () => true, open, () => ({ mode: 'window', lifetime }));
  vi.spyOn(window, 'focus').mockImplementation(() => {});
  notifier.setEligible([session]);
  await notifier.observe(session, value('running', 1)); await notifier.observe(session, value('idle', 2));
  notifier.setEligible([]);
  expect(instances[0]!.close).not.toHaveBeenCalled();
  await notifier.observe(session, value('running', 3)); await notifier.observe(session, value('waiting', 4));
  expect(instances).toHaveLength(1);
  instances[0]!.onclick!(); expect(open).toHaveBeenCalledExactlyOnceWith(session);
  notifier.dispose();
});

it.each(['mode', 'access', 'scope', 'disposal', 'mode round trip', 'access renewal'] as const)('retires delivered Window clicks after %s changes', async change => {
  const { instances } = setup();
  const open = vi.fn(); let enabled = true, policy: { mode: 'window' | 'bot'; lifetime: object } = { mode: 'window', lifetime: {} };
  const notifier = new SessionAttentionNotifications('window-fences', () => enabled, open, () => policy);
  notifier.setEligible([session]); await notifier.observe(session, value('running', 1)); await notifier.observe(session, value('idle', 2));
  if (change === 'access' || change === 'access renewal') { enabled = false; policy = { ...policy, lifetime: {} }; }
  else if (change === 'disposal') notifier.dispose();
  else policy = { mode: change === 'mode' || change === 'mode round trip' ? 'bot' : 'window', lifetime: {} };
  notifier.setEligible([session]);
  if (change === 'mode round trip') policy = { mode: 'window', lifetime: {} };
  if (change === 'access renewal') { enabled = true; policy = { ...policy, lifetime: {} }; }
  notifier.setEligible([session]); instances[0]!.onclick!(); expect(open).not.toHaveBeenCalled();
  notifier.dispose();
});

it.each(['mode', 'access'] as const)('does not deliver a delayed Window result after a %s round trip', async change => {
  const { instances } = setup();
  let policy: { mode: 'window' | 'bot'; lifetime: object } = { mode: 'window', lifetime: {} };
  const notifier = new SessionAttentionNotifications('delayed-window', () => true, () => {}, () => policy);
  let finish!: (buffer: ArrayBuffer) => void;
  vi.stubGlobal('crypto', { subtle: { digest: () => new Promise<ArrayBuffer>(resolve => { finish = resolve; }) } });
  notifier.setEligible([session]); await notifier.observe(session, value('running', 1));
  const pending = notifier.observe(session, value('idle', 2));
  policy = { mode: change === 'mode' ? 'bot' : 'window', lifetime: {} }; notifier.setEligible([session]);
  policy = { mode: 'window', lifetime: {} }; notifier.setEligible([session]);
  finish(new Uint8Array([1, 2, 3]).buffer); await pending;
  expect(instances).toHaveLength(0); notifier.dispose();
});

it.each([false, true])('fences async fingerprinting after eligibility changes (reenter: %s)', async reenter => {
  const { notifier, instances } = setup();
  let finish!: (buffer: ArrayBuffer) => void;
  vi.stubGlobal('crypto', { subtle: { digest: vi.fn(() => new Promise<ArrayBuffer>(resolve => { finish = resolve; })) } });
  notifier.setEligible([session]);
  await notifier.observe(session, value('running', 1));
  const pending = notifier.observe(session, value('idle', 2));
  notifier.setEligible([]);
  if (reenter) notifier.setEligible([session]);
  finish(new Uint8Array([1, 2, 3]).buffer);
  await pending;
  expect(instances).toHaveLength(0);
  notifier.dispose();
});

it('notifies once after observed work, not for initial idle or repeated snapshots; clicking focuses the owner', async () => {
  const { notifier, open, instances } = setup();
  const focus = vi.spyOn(window, 'focus').mockImplementation(() => {});
  await notifier.observe(session, value('idle', 1));
  expect(instances).toHaveLength(0);
  await notifier.observe(session, value('running', 2));
  await notifier.observe(session, value('idle', 4));
  await notifier.observe(session, value('idle', 4));
  expect(instances).toHaveLength(1);
  instances[0]!.onclick!();
  expect(focus).toHaveBeenCalledOnce();
  expect(open).toHaveBeenCalledWith(session);
  expect(instances[0]!.close).toHaveBeenCalledOnce();
  notifier.dispose();
});
it('retains observed work across reconnect but never treats replaced history or failures as completion', async () => {
  const { notifier, instances } = setup();
  await notifier.observe(session, value('running', 2));
  await notifier.observe(session, { connection: 'disconnected' });
  await notifier.observe(session, value('idle', 4));
  expect(instances).toHaveLength(1);
  await notifier.observe(session, value('running', 5));
  await notifier.observe(session, value('idle', 6, 'replacement'));
  await notifier.observe(session, value('running', 7, 'replacement'));
  await notifier.observe(session, value('failed', 8, 'replacement'));
  await notifier.observe(session, value('idle', 9, 'replacement'));
  expect(instances).toHaveLength(1);
  notifier.dispose();
});
it('does not replay completion after permission is granted or notifications are reenabled', async () => {
  const { notifier, instances, FakeNotification } = setup();
  FakeNotification.permission = 'default';
  await notifier.observe(session, value('running', 2));
  await notifier.observe(session, value('idle', 4));
  FakeNotification.permission = 'granted';
  await notifier.observe(session, value('idle', 4));
  expect(instances).toHaveLength(0);
  notifier.dispose();
});
it('notifies pending attention once, then completion after work resumes, without re-alerting on reconnect', async () => {
  const { notifier, instances } = setup();
  await notifier.observe(session, value('waiting', 1));
  expect(instances).toHaveLength(0);
  await notifier.observe(session, value('running', 2));
  await notifier.observe(session, value('waiting', 3));
  await notifier.observe(session, value('waiting', 4));
  await notifier.observe(session, { connection: 'disconnected' });
  await notifier.observe(session, value('waiting', 4));
  expect(instances).toHaveLength(1);
  await notifier.observe(session, value('running', 5));
  await notifier.observe(session, value('idle', 6));
  expect(instances).toHaveLength(2);
  notifier.dispose();
});

it('does not notify quiet reviews but delivers a later visible assessment and pending input', async () => {
  const { notifier, instances } = setup();
  const background = { id: 'review', kind: 'review' as const, status: 'silent' as const };
  await notifier.observe(session, { ...value('running', 1), background });
  await notifier.observe(session, { ...value('idle', 1), background });
  expect(instances).toHaveLength(0);
  await notifier.observe(session, { ...value('idle', 3), background: { ...background, status: 'visible' } });
  expect(instances).toHaveLength(1);
  await notifier.observe(session, { ...value('running', 4), background });
  await notifier.observe(session, { ...value('waiting', 4), background });
  expect(instances).toHaveLength(2);
  notifier.dispose();
});

it('shows only the reminders its rule admits: a muted assistant none, a group set to needs you only that one', async () => {
  const { notifier, instances } = setup();
  const muted = { ...session, nativeSessionId: 'muted' }, quiet = { ...session, nativeSessionId: 'quiet' };
  const rules: Record<string, readonly string[]> = { [sessionKey(muted)]: [], [sessionKey(quiet)]: ['waiting'] };
  notifier.setReminderRule((key, reminder) => rules[key]?.includes(reminder) ?? true);
  for (const target of [muted, quiet]) await notifier.remind(target, 'idle', 'finished');
  await notifier.remind(muted, 'waiting', 'asks');
  await notifier.remind(quiet, 'waiting', 'asks');
  await notifier.remind(session, 'idle', 'finished');
  expect(instances.map(item => item.title)).toEqual(['Research needs you', 'Research finished']);
  notifier.dispose();
});

describe('through the service worker registration', () => {
  function withRegistration() {
    const { notifier: _unused, instances, FakeNotification } = setup(); _unused.dispose();
    const shown: { title: string; options: NotificationOptions & { data: { url: string; at: number; kind: string }; tag: string }; close: ReturnType<typeof vi.fn<() => void>> }[] = [];
    const registration: NotificationRegistration = {
      showNotification: async (title, options) => { shown.push({ title, options: options as never, close: vi.fn<() => void>() }); },
      getNotifications: async filter => shown.filter(item => !filter?.tag || item.options.tag === filter.tag).map(item => ({ data: item.options.data, close: item.close })),
    };
    const open = vi.fn();
    let locale: 'en' | 'zh' = 'zh';
    const notifier = new SessionAttentionNotifications('worker', () => true, open, undefined, () => locale, async () => registration);
    return { notifier, shown, instances, FakeNotification, open, setLocale: (next: 'en' | 'zh') => { locale = next; } };
  }

  it('shows the push format through the registration, never as the page\'s own notification', async () => {
    const { notifier, shown, instances } = withRegistration();
    notifier.setReminderSenders((target, reminder) => ({ name: 'Chief', text: 'Deployed. All checks pass.', url: '/?mode=bot&section=team&bot=chief', ...(reminder === 'waiting' ? { member: 'Reviewer' } : {}) }));
    await notifier.remind(session, 'idle', 'finished');
    await notifier.remind(session, 'waiting', 'asks');
    expect(instances).toHaveLength(0);
    const tag = pushTag({ hostId: 'host', providerId: 'codex', nativeSessionId: 'native' });
    const push = (kind: 'finished' | 'needs_you', member?: string) => reminderNotification(encodePushReminder({ v: 1, kind, name: 'Chief', ...(member ? { member } : {}), locale: 'zh', url: '/?mode=bot&section=team&bot=chief', tag, at: 1, text: 'Deployed. All checks pass.' }), undefined);
    expect(shown.map(item => ({ title: item.title, options: { ...item.options, data: { ...item.options.data, at: 1 } } }))).toEqual([push('finished'), push('needs_you', 'Reviewer')]);
    notifier.dispose();
  });

  it('speaks for a session outside any assistant by its title, opening its Window address', async () => {
    const { notifier, shown, setLocale } = withRegistration();
    setLocale('en');
    await notifier.observe(session, value('running', 1));
    await notifier.observe(session, value('idle', 2));
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ title: 'Research finished', options: { lang: 'en', icon: '/app/icon-192.png', badge: '/app/icon-monochrome-192.png', data: { url: '/?host=host&provider=codex&session=native', kind: 'finished' } } });
    expect(shown[0]!.options).not.toHaveProperty('body');
    notifier.dispose();
  });

  it('closes what it showed when the session leaves Bot mode\'s reminders, and leaves a push of the same tag', async () => {
    const { notifier, shown } = withRegistration();
    notifier.setEligible([session]);
    await notifier.remind(session, 'waiting', 'asks');
    const push = { title: 'Chief needs you', options: { ...shown[0]!.options, data: { ...shown[0]!.options.data, at: -1 } }, close: vi.fn() };
    shown.push(push);
    notifier.setEligible([]);
    await vi.waitFor(() => expect(shown[0]!.close).toHaveBeenCalledOnce());
    expect(push.close).not.toHaveBeenCalled();
    notifier.dispose();
  });
});

describe('a chat on screen (push-notifications N11)', () => {
  const hide = (hidden: boolean) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => hidden ? 'hidden' : 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  };
  afterEach(() => { delete (document as { visibilityState?: unknown }).visibilityState; });

  it('reminds of no chat this visible page shows, and of it again once the page is hidden or shows another', async () => {
    const { notifier, instances } = setup();
    notifier.setOnScreen([session]);
    await notifier.remind(session, 'idle', 'reply-1');
    expect(instances).toHaveLength(0);
    hide(true);
    await notifier.remind(session, 'idle', 'reply-2');
    expect(instances.map(item => item.title)).toEqual(['Research finished']);
    hide(false);
    notifier.setOnScreen([{ ...session, nativeSessionId: 'other' }]);
    await notifier.remind(session, 'idle', 'reply-3');
    expect(instances).toHaveLength(2);
    notifier.dispose();
  });
});
