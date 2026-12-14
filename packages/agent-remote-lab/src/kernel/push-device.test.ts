// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { PushDevice, PushSubscriptionRequest } from '@orchardworks/agent-remote-protocol';
import { pushOffWhileAllowed } from './usePushDevice.js';
import { createPushDevice, pushAvailability, reconcilePush, renewalBackoffMs, renewPush, transientPushFailure, type BrowserSubscription, type PushFacts, type PushRegistration } from './push-device.js';

const KEY = 'BJCvH34pg0ewCKH6gjeQ0zKQ5AVHcXEq9FAwfZ2q8QgvchIBo6aNBy69BP9Gu4ndH8GG7coRd_b2m8QvfdaK0T4';
const OTHER_KEY = 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
const AUTH = 'BTBZMqHH6r4Tts7J_aSIgg';
const DESKTOP: PushFacts = { serviceWorker: true, pushManager: true, notifications: true, ios: false, installed: false, permission: 'default', relayKey: true };

describe('where push works', () => {
  it.each([
    ['a desktop browser', {}, 'available'],
    ['an iPhone tab: only the app on the Home Screen', { ios: true, pushManager: false }, 'install'],
    ['an iPhone tab even where the browser has the API', { ios: true }, 'install'],
    ['the app on an iPhone\'s Home Screen', { ios: true, installed: true }, 'available'],
    ['the app on an older iPhone without push', { ios: true, installed: true, pushManager: false }, 'unsupported'],
    ['a page without its service worker (a development build)', { serviceWorker: false }, 'unsupported'],
    ['a browser without notifications', { notifications: false }, 'unsupported'],
    ['before the Relay answered', { relayKey: undefined }, 'checking'],
    ['a Relay that sends no pushes', { relayKey: false }, 'server'],
    ['a site whose notifications are blocked', { permission: 'denied' }, 'blocked'],
    ['a site that already allows them', { permission: 'granted' }, 'available'],
  ] as const)('%s: %s', (_name, change, availability) => {
    expect(pushAvailability({ ...DESKTOP, ...change } as PushFacts)).toBe(availability);
  });
});

describe('bringing the browser and the Relay together at a start', () => {
  const kept = { endpoint: 'https://fcm.googleapis.com/fcm/send/a', locale: 'en' as const };
  it.each([
    ['nothing kept: nothing to do', {}, { endpoint: kept.endpoint, key: KEY }, 'none'],
    ['both agree', { device: kept }, { endpoint: kept.endpoint, key: KEY }, 'none'],
    ['the browser dropped its subscription: the Relay forgets it', { device: kept }, undefined, 'forget'],
    ['made with an older key: subscribe again', { device: kept }, { endpoint: kept.endpoint, key: OTHER_KEY }, 'resubscribe'],
    ['a browser that does not say its key is taken at its word', { device: kept }, { endpoint: kept.endpoint }, 'none'],
    ['the browser has a new endpoint', { device: kept }, { endpoint: 'https://fcm.googleapis.com/fcm/send/b', key: KEY }, 'save'],
    ['the language changed', { device: { ...kept, locale: 'zh' as const } }, { endpoint: kept.endpoint, key: KEY }, 'save'],
    ['the switch changed', { device: { ...kept, paused: true as const } }, { endpoint: kept.endpoint, key: KEY }, 'save'],
    ['the previews switch changed', { device: { ...kept, hidePreviews: true as const } }, { endpoint: kept.endpoint, key: KEY }, 'save'],
  ] as const)('%s', (_name, relay, browser, action) => {
    expect(reconcilePush({ publicKey: KEY, ...relay }, browser, { locale: 'en', paused: false, hidePreviews: false })).toBe(action);
  });
});

/** A browser with a push manager and a permission the test sets, and a Relay that keeps one record. */
function device(options: { permission?: NotificationPermission; registered?: boolean; browserKey?: string; held?: boolean; relayDevice?: PushDevice['device']; relayRefuses?: boolean | number; wanted?: boolean; browserRefuses?: string; clock?: { at: number }; failTimes?: number } = {}) {
  const log: string[] = [];
  let permission: NotificationPermission = options.permission === 'granted' ? 'granted' : 'default';
  let browser: BrowserSubscription | null = null;
  const subscription = (endpoint: string, key: string): BrowserSubscription => ({ endpoint, options: { applicationServerKey: Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/') + '='), c => c.charCodeAt(0)).buffer },
    toJSON: () => ({ endpoint, keys: { p256dh: OTHER_KEY, auth: AUTH } }), unsubscribe: async () => { log.push(`unsubscribe ${endpoint}`); browser = null; return true; } });
  if (options.held) browser = subscription('https://fcm.googleapis.com/fcm/send/held', options.browserKey ?? KEY);
  let relay: PushDevice = { publicKey: KEY, ...(options.relayDevice ? { device: options.relayDevice } : {}) };
  const registration: PushRegistration = { pushManager: {
    getSubscription: async () => { log.push('ask browser'); return browser; },
    subscribe: async ({ applicationServerKey }) => { log.push(`subscribe ${applicationServerKey.length}`); if (options.browserRefuses && (options.failTimes === undefined || options.failTimes-- > 0)) throw new DOMException('push service unavailable', options.browserRefuses); browser = subscription('https://fcm.googleapis.com/fcm/send/new', KEY); return browser; },
  } };
  let locale: 'en' | 'zh' = 'en', paused = false, hidePreviews = false, wanted = options.wanted ?? false;
  const controller = createPushDevice({
    facts: () => ({ pushManager: true, notifications: true, ios: false, installed: false, permission }),
    relay: {
      device: async () => relay,
      subscribe: async (request: PushSubscriptionRequest) => {
        log.push(`save ${request.endpoint} ${request.locale}${request.paused ? ' paused' : ''}${request.hidePreviews ? ' no-previews' : ''}`);
        if (options.relayRefuses) throw Object.assign(new Error('refused'), { name: 'PushRequestError', ...(typeof options.relayRefuses === 'number' ? { status: options.relayRefuses } : {}) });
        relay = { publicKey: KEY, device: { endpoint: request.endpoint, locale: request.locale, ...(request.paused ? { paused: true as const } : {}), ...(request.hidePreviews ? { hidePreviews: true as const } : {}) } }; return relay;
      },
      unsubscribe: async () => { log.push('forget'); relay = { publicKey: KEY }; return relay; },
    },
    registration: async () => options.registered === false ? undefined : registration,
    requestPermission: async () => { log.push('permission'); permission = options.permission === 'denied' ? 'denied' : 'granted'; return permission; },
    wanted: { read: () => wanted, write: on => { wanted = on; } },
    ...(options.clock ? { now: () => options.clock!.at } : {}),
  }, { locale: () => locale, paused: () => paused, hidePreviews: () => hidePreviews });
  return { controller, log, setLocale: (next: 'en' | 'zh') => { locale = next; }, setPaused: (next: boolean) => { paused = next; }, setHidePreviews: (next: boolean) => { hidePreviews = next; }, browser: () => browser, wanted: () => wanted };
}

describe('one tap', () => {
  it('asks the permission before anything else, subscribes with the Relay\'s key and gives the Relay the subscription', async () => {
    const d = device();
    await d.controller.refresh();
    expect(d.controller.view()).toEqual({ availability: 'available', status: 'off' });
    const tap = d.controller.enable();
    expect(d.log).toEqual(['permission']);
    await tap;
    expect(d.log).toEqual(['permission', 'ask browser', 'subscribe 65', 'save https://fcm.googleapis.com/fcm/send/new en']);
    expect(d.controller.view()).toEqual({ availability: 'available', status: 'on' });
  });

  it('reuses a subscription the browser holds with the Relay\'s key, and makes a new one for another key', async () => {
    const same = device({ held: true });
    await same.controller.enable();
    expect(same.log).toEqual(['permission', 'ask browser', 'save https://fcm.googleapis.com/fcm/send/held en']);
    const older = device({ held: true, browserKey: OTHER_KEY });
    await older.controller.enable();
    expect(older.log).toEqual(['permission', 'ask browser', 'unsubscribe https://fcm.googleapis.com/fcm/send/held', 'subscribe 65', 'save https://fcm.googleapis.com/fcm/send/new en']);
  });

  it('says why when the permission is refused, the browser cannot subscribe or the Relay refuses', async () => {
    const denied = device({ permission: 'denied' });
    await denied.controller.refresh();
    expect(denied.controller.view().availability).toBe('available');
    await denied.controller.enable();
    expect(denied.controller.view()).toMatchObject({ status: 'failed', failure: 'denied', availability: 'blocked' });
    const noWorker = device({ registered: false });
    await noWorker.controller.enable();
    expect(noWorker.controller.view()).toMatchObject({ status: 'failed', failure: 'subscribe' });
    const refused = device({ relayRefuses: true });
    await refused.controller.enable();
    expect(refused.controller.view()).toMatchObject({ status: 'failed', failure: 'relay' });
  });

  it('turns off: the Relay forgets the device and the browser drops its subscription', async () => {
    const d = device({ permission: 'granted' });
    await d.controller.enable();
    await d.controller.disable();
    expect(d.log.slice(-3)).toEqual(['forget', 'ask browser', 'unsubscribe https://fcm.googleapis.com/fcm/send/new']);
    expect([d.controller.view().status, d.browser()]).toEqual(['off', null]);
  });
});

describe('a start and a change', () => {
  it('asks the browser\'s push manager nothing at a start for a device the Relay keeps no subscription of', async () => {
    const d = device({ held: true });
    await d.controller.refresh();
    expect(d.log).toEqual([]);
    expect(d.controller.view()).toEqual({ availability: 'available', status: 'off' });
  });

  it('forgets at the Relay a subscription the browser no longer holds, and tells it a new language or switch', async () => {
    const dropped = device({ relayDevice: { endpoint: 'https://fcm.googleapis.com/fcm/send/old', locale: 'en' } });
    await dropped.controller.refresh();
    expect([dropped.log, dropped.controller.view().status]).toEqual([['ask browser', 'forget'], 'off']);
    const d = device({ permission: 'granted' });
    await d.controller.enable();
    d.setLocale('zh'); d.setPaused(true);
    await d.controller.sync();
    expect(d.log.slice(-2)).toEqual(['ask browser', 'save https://fcm.googleapis.com/fcm/send/new zh paused']);
    d.setHidePreviews(true);
    await d.controller.sync();
    expect(d.log.slice(-2)).toEqual(['ask browser', 'save https://fcm.googleapis.com/fcm/send/new zh paused no-previews']);
    // A start after the switch went back on tells the Relay again.
    d.setHidePreviews(false);
    await d.controller.refresh();
    expect(d.log.at(-1)).toBe('save https://fcm.googleapis.com/fcm/send/new zh paused');
  });
});

describe('keeping push on where it was turned on', () => {
  const kept = { endpoint: 'https://fcm.googleapis.com/fcm/send/held', locale: 'en' as const };
  it.each([
    ['the Relay forgot the device (sign-out, a 410)', { publicKey: KEY }, { endpoint: kept.endpoint }, true, 'granted', true],
    ['the browser dropped its subscription', { publicKey: KEY, device: kept }, undefined, true, 'granted', true],
    ['both agree', { publicKey: KEY, device: kept }, { endpoint: kept.endpoint }, true, 'granted', false],
    ['never turned on here', { publicKey: KEY }, undefined, false, 'granted', false],
    ['notifications no longer allowed', { publicKey: KEY }, undefined, true, 'default', false],
    ['a Relay that sends no pushes', {}, undefined, true, 'granted', false],
  ] as const)('%s: renew %s', (_name, relay, browser, wanted, permission, renew) => {
    expect(renewPush(relay, browser, wanted, permission)).toBe(renew);
  });

  it('gives a Relay that forgot the device the subscription the browser still holds, with no prompt', async () => {
    const d = device({ permission: 'granted', held: true, wanted: true });
    await d.controller.refresh();
    expect([d.log, d.controller.view().status]).toEqual([['ask browser', 'save https://fcm.googleapis.com/fcm/send/held en', 'ask browser'], 'on']);
  });

  it('makes a subscription the browser lost again instead of turning push off', async () => {
    const d = device({ permission: 'granted', wanted: true, relayDevice: { endpoint: 'https://fcm.googleapis.com/fcm/send/old', locale: 'en' } });
    await d.controller.refresh();
    expect(d.log).not.toContain('permission');
    expect(d.log).not.toContain('forget');
    expect([d.log.filter(line => line.startsWith('save')), d.controller.view().status]).toEqual([['save https://fcm.googleapis.com/fcm/send/new en'], 'on']);
  });

  it('still forgets a lost subscription it cannot make again, and remembers the choice with the tap and with turning off', async () => {
    const lost = device({ permission: 'granted', wanted: true, registered: false, relayDevice: { endpoint: 'https://fcm.googleapis.com/fcm/send/old', locale: 'en' } });
    await lost.controller.refresh();
    expect([lost.log, lost.controller.view().status]).toEqual([['forget'], 'off']);
    const d = device({ permission: 'granted' });
    await d.controller.enable();
    expect(d.wanted()).toBe(true);
    await d.controller.disable();
    expect(d.wanted()).toBe(false);
    const earlier = device({ held: true, relayDevice: kept });
    await earlier.controller.refresh();
    expect(earlier.wanted()).toBe(true);
  });

  it.each([
    ['the browser refuses the permission', { browserRefuses: 'NotAllowedError' }],
    ['the subscription is invalid', { browserRefuses: 'InvalidAccessError' }],
    ['the Relay rejects the subscription', { relayRefuses: 400 }],
  ] as const)('a renewal refused (%s) is tried once: push says off, with the tap to turn it on, and later starts try nothing', async (_name, refuses) => {
    const d = device({ permission: 'granted', wanted: true, ...refuses, relayDevice: { endpoint: 'https://fcm.googleapis.com/fcm/send/old', locale: 'en' } });
    await d.controller.refresh();
    expect(d.log.filter(line => line.startsWith('subscribe') || line.startsWith('save'))).toHaveLength('relayRefuses' in refuses ? 2 : 1);
    expect(d.log.at(-1)).toBe('forget');
    expect(d.controller.view()).toEqual({ availability: 'available', status: 'off' });
    expect(pushOffWhileAllowed(d.controller.view(), true)).toBe(true);
    expect(d.wanted()).toBe(false);
    const tried = d.log.length;
    for (let start = 0; start < 3; start += 1) await d.controller.refresh();
    expect(d.log.slice(tried).filter(line => line.startsWith('subscribe') || line.startsWith('save'))).toEqual([]);
    expect(d.controller.view().status).toBe('off');
  });

  it.each([
    ['the push service is out of reach', { browserRefuses: 'AbortError' }],
    ['the Relay answers 503', { relayRefuses: 503 }],
  ] as const)('a renewal that meets a passing fault (%s) keeps push on and tries again later, after a backoff that grows to a bound', async (_name, fault) => {
    const clock = { at: 1_000_000 };
    const d = device({ permission: 'granted', wanted: true, clock, ...fault, relayDevice: { endpoint: 'https://fcm.googleapis.com/fcm/send/old', locale: 'en' } });
    const attempts = () => d.log.filter(line => line.startsWith('subscribe') || line.startsWith('save')).length;
    await d.controller.refresh();
    expect(d.controller.view()).toEqual({ availability: 'available', status: 'on', retrying: true });
    expect(pushOffWhileAllowed(d.controller.view(), true)).toBe(false);
    expect([d.wanted(), d.log.includes('forget')]).toEqual([true, false]);
    // Within the backoff a start or a return tries nothing; after it, one more try, and the wait doubles (30 s, then 60 s).
    let tried = attempts();
    for (let start = 0; start < 5; start += 1) await d.controller.refresh();
    expect(attempts()).toBe(tried);
    clock.at += 30_000; await d.controller.refresh();
    expect(attempts()).toBeGreaterThan(tried); tried = attempts();
    clock.at += 30_000; await d.controller.refresh();
    expect(attempts()).toBe(tried);
    clock.at += 30_000; await d.controller.refresh();
    expect(attempts()).toBeGreaterThan(tried);
    expect(d.controller.view()).toMatchObject({ status: 'on', retrying: true });
    expect([1, 2, 3, 7, 20].map(renewalBackoffMs)).toEqual([30_000, 60_000, 120_000, 30 * 60_000, 30 * 60_000]);
  });

  it('a passing fault that clears renews push at the next try', async () => {
    const clock = { at: 0 };
    const d = device({ permission: 'granted', wanted: true, clock, browserRefuses: 'NetworkError', failTimes: 1 });
    await d.controller.refresh();
    expect(d.controller.view()).toMatchObject({ status: 'on', retrying: true });
    clock.at += 30_000; await d.controller.refresh();
    expect(d.controller.view()).toEqual({ availability: 'available', status: 'on' });
    expect(d.log.filter(line => line.startsWith('save'))).toEqual(['save https://fcm.googleapis.com/fcm/send/new en']);
  });

  it.each([
    [new TypeError('Failed to fetch'), true], [Object.assign(new Error('x'), { name: 'PushRequestError', status: 502 }), true],
    [Object.assign(new Error('x'), { name: 'PushRequestError', status: 429 }), true], [new DOMException('x', 'TimeoutError'), true],
    [Object.assign(new Error('x'), { name: 'PushRequestError', status: 403 }), false], [new DOMException('x', 'NotAllowedError'), false],
    [new DOMException('x', 'InvalidStateError'), false], [new Error('unknown'), false],
  ] as const)('%s is a passing fault: %s', (error, transient) => { expect(transientPushFailure(error)).toBe(transient); });
});
