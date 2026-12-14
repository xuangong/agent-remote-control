/**
 * "Notify me on this device" (Settings > Assistants, I5c): this device's Web Push subscription, so the Relay reaches it when no page of
 * Orchard runs. The rules are pure; `createPushDevice` drives them over ports (the browser's push manager and permission, the Relay).
 * - Where push works (`pushAvailability`): a desktop or Android browser with a service worker and the Push API, and on an iPhone or iPad
 *   only the app added to the home screen, which is Apple's rule. Elsewhere Settings says why it does not.
 * - One tap (`enable`) asks the browser's permission first, while the tap still counts as the person's gesture, then subscribes with the
 *   Relay's VAPID key and gives the subscription to the Relay with the device's language, its own Notifications switch and its "Show
 *   previews" switch (on by default; off, the Relay's reminders carry no text of the message).
 * - Each page start reconciles the browser's subscription with what the Relay keeps (`reconcilePush`): a subscription the browser no
 *   longer holds is forgotten, one made with an older key is made again, and a new endpoint, language or switches are told to the Relay.
 *   The push manager is asked only on a tap, and at a start only for a device the Relay keeps a subscription of or that turned push on.
 * - A device that turned push on keeps it on (`renewPush`): this page remembers the choice, and a start that finds the subscription
 *   lost while the browser still allows notifications makes it again instead of turning push off. The Relay forgets a device at
 *   sign-out, at a revoked browser and at a push service's 404 or 410, and a browser drops its own subscription when it expires or the
 *   site's data is cleared; before this, any of these left push off for good on a device whose notifications stayed allowed. A renewal
 *   refused (`transientPushFailure` false) is tried once: the page then forgets the choice and says push is off, with the tap that turns
 *   it on. A passing fault keeps push on and tries again at a later start or return after a bounded backoff (`renewalBackoffMs`), while
 *   the page shows its own reminders.
 */
import type { PushDevice, PushLocale, PushSubscriptionRequest } from '@orchardworks/agent-remote-protocol';

/** Whether this device can turn push on, or why it cannot. */
export type PushAvailability = 'checking' | 'available' | 'install' | 'unsupported' | 'blocked' | 'server';

/** What the page knows of this browser and of the Relay. */
export interface PushFacts {
  /** A secure origin with a service worker registered (a production build), and the Push and Notifications APIs. */
  readonly serviceWorker: boolean;
  readonly pushManager: boolean;
  readonly notifications: boolean;
  /** An iPhone or iPad, where only the app added to the home screen receives pushes. */
  readonly ios: boolean;
  readonly installed: boolean;
  readonly permission: NotificationPermission;
  /** The Relay sends pushes (it has a key), does not, or has not said yet. */
  readonly relayKey?: boolean;
}

export function pushAvailability(facts: PushFacts): PushAvailability {
  if (facts.ios && !facts.installed) return 'install';
  if (!facts.serviceWorker || !facts.pushManager || !facts.notifications) return 'unsupported';
  if (facts.relayKey === undefined) return 'checking';
  if (!facts.relayKey) return 'server';
  if (facts.permission === 'denied') return 'blocked';
  return 'available';
}

/** The browser's subscription as reconciling reads it. */
export interface BrowserPush { readonly endpoint: string; readonly key?: string }
/** What a page start does about this device's subscription. */
export type PushReconcile = 'none' | 'forget' | 'resubscribe' | 'save';

/**
 * What the page does with the Relay's record of this device and the browser's subscription: nothing when they agree, forget the record
 * the browser no longer backs, subscribe again when the browser's was made with another key, and save what changed.
 */
export function reconcilePush(relay: PushDevice, browser: BrowserPush | undefined, wanted: { locale: PushLocale; paused: boolean; hidePreviews: boolean }): PushReconcile {
  const kept = relay.device;
  if (!kept) return 'none';
  if (!browser) return 'forget';
  if (relay.publicKey && browser.key && browser.key !== relay.publicKey) return 'resubscribe';
  if (browser.endpoint !== kept.endpoint || kept.locale !== wanted.locale || !!kept.paused !== wanted.paused || !!kept.hidePreviews !== wanted.hidePreviews) return 'save';
  return 'none';
}

/**
 * Whether a start makes this device's subscription again: the person turned push on here and the browser still allows notifications, the
 * Relay sends pushes, and the Relay's record or the browser's subscription is gone.
 */
export function renewPush(relay: PushDevice, browser: BrowserPush | undefined, wanted: boolean, permission: NotificationPermission): boolean {
  return wanted && permission === 'granted' && !!relay.publicKey && (!relay.device || !browser);
}

/**
 * Whether a failed renewal is a passing fault, tried again later, rather than a refusal: the network or a timeout (a failed fetch, a
 * push service out of reach, which browsers report as `AbortError`), or a Relay that answered 408, 429 or 5xx. A refused permission,
 * an invalid subscription or key, or any other answer of the Relay is a refusal.
 */
export function transientPushFailure(error: unknown): boolean {
  const failure = error as { name?: unknown; status?: unknown } | null;
  if (failure?.name === 'PushRequestError') return typeof failure.status === 'number' && (failure.status >= 500 || failure.status === 408 || failure.status === 429);
  return error instanceof TypeError || failure?.name === 'AbortError' || failure?.name === 'NetworkError' || failure?.name === 'TimeoutError';
}
/** How long a renewal that met a passing fault waits before the next start or return tries again: doubling from 30 s, at most 30 min. */
export function renewalBackoffMs(failures: number): number {
  return Math.min(30_000 * 2 ** Math.max(0, failures - 1), 30 * 60_000);
}

/** A subscription as the browser hands it out. */
export interface BrowserSubscription {
  readonly endpoint: string;
  readonly options?: { readonly applicationServerKey?: ArrayBuffer | null };
  toJSON(): { endpoint?: string; keys?: Record<string, string> };
  unsubscribe(): Promise<boolean>;
}
export interface PushRegistration {
  readonly pushManager: {
    getSubscription(): Promise<BrowserSubscription | null>;
    subscribe(options: { userVisibleOnly: true; applicationServerKey: Uint8Array }): Promise<BrowserSubscription>;
  };
}
export interface PushPorts {
  /** The browser's facts; whether a worker is registered and what the Relay says, the controller finds out itself. */
  facts(): Omit<PushFacts, 'relayKey' | 'serviceWorker'>;
  readonly relay: { device(): Promise<PushDevice>; subscribe(request: PushSubscriptionRequest): Promise<PushDevice>; unsubscribe(): Promise<PushDevice> };
  /** The page's service worker registration, when it has one. */
  registration(): Promise<PushRegistration | undefined>;
  requestPermission(): Promise<NotificationPermission>;
  /** The time, for the backoff of a renewal that met a passing fault. */
  now?(): number;
  /** This device's own memory that the person turned push on here, so a lost subscription is made again (`renewPush`). */
  readonly wanted?: { read(): boolean; write(on: boolean): void };
}
export interface PushSettings { locale(): PushLocale; paused(): boolean; hidePreviews(): boolean }

export type PushStatus = 'checking' | 'off' | 'on' | 'working' | 'failed';
export interface PushDeviceView {
  readonly availability: PushAvailability;
  readonly status: PushStatus;
  /** Why the last tap did not turn push on: the browser's permission was refused, the browser could not subscribe, or the Relay refused. */
  readonly failure?: 'denied' | 'subscribe' | 'relay';
  /** Push stays on, but its renewal met a passing fault and waits to be tried again: until then the page shows its own reminders. */
  readonly retrying?: true;
}

const toBase64url = (bytes: ArrayBuffer | Uint8Array) => {
  let binary = '';
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromBase64url = (value: string) => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4)), character => character.charCodeAt(0));
const browserPush = (subscription: BrowserSubscription | null | undefined): BrowserPush | undefined => subscription ? {
  endpoint: subscription.endpoint, ...(subscription.options?.applicationServerKey ? { key: toBase64url(subscription.options.applicationServerKey) } : {}) } : undefined;

export type PushDeviceController = ReturnType<typeof createPushDevice>;

export function createPushDevice(ports: PushPorts, settings: PushSettings) {
  let view: PushDeviceView = { availability: 'checking', status: 'checking' };
  let relay: PushDevice | undefined;
  let registered = false;
  const listeners = new Set<() => void>();
  /** Renewals that met a passing fault in a row, and when the next may be tried. */
  let renewal = { failures: 0, retryAt: 0 };
  const now = () => ports.now?.() ?? Date.now();
  const set = (next: Partial<PushDeviceView>) => {
    const { failure: _failure, retrying: _retrying, ...rest } = view;
    view = { ...rest, ...next, availability: pushAvailability({ ...ports.facts(), serviceWorker: registered, ...(relay ? { relayKey: !!relay.publicKey } : {}) }) };
    for (const listener of listeners) listener();
  };
  const request = (subscription: BrowserSubscription): PushSubscriptionRequest => {
    const json = subscription.toJSON();
    return { endpoint: subscription.endpoint, keys: { p256dh: json.keys?.p256dh ?? '', auth: json.keys?.auth ?? '' }, locale: settings.locale(),
      ...(settings.paused() ? { paused: true as const } : {}), ...(settings.hidePreviews() ? { hidePreviews: true as const } : {}) };
  };
  const registration = async () => {
    const found = await ports.registration().catch(() => undefined);
    registered = !!found;
    return found;
  };
  const current = async () => (await registration())?.pushManager.getSubscription().catch(() => null) ?? null;
  const wanted = () => ports.wanted?.read() ?? false;
  const remember = (on: boolean) => ports.wanted?.write(on);
  /** Gives the Relay the browser's subscription when it was made with the Relay's key, else makes a new one. */
  async function subscribeWith(target: PushRegistration, key: string, existing: BrowserSubscription | null): Promise<void> {
    const browser = browserPush(existing);
    if (existing && (!browser?.key || browser.key === key)) relay = await ports.relay.subscribe(request(existing));
    else await subscribeAgain(target, key, existing);
  }
  async function subscribeAgain(target: PushRegistration, key: string, old: BrowserSubscription | null): Promise<void> {
    await old?.unsubscribe().catch(() => false);
    const fresh = await target.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromBase64url(key) });
    relay = await ports.relay.subscribe(request(fresh));
  }

  return {
    view: (): PushDeviceView => view,
    subscribe(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; },
    /**
     * Asks the Relay and the browser, and brings them together (`reconcilePush`). The browser's push manager is asked only about a
     * device the Relay keeps a subscription of: a device that never turned push on costs no push manager call at a start (and WebKit's
     * test build, which has no push daemon, hangs the page on one).
     */
    async refresh(): Promise<void> {
      const keeping = () => wanted() && ports.facts().permission === 'granted';
      try { relay = await ports.relay.device(); } catch (error) {
        await registration();
        if (keeping() && transientPushFailure(error)) { set({ status: 'on', retrying: true }); return; }
        set({ status: view.status === 'checking' ? 'off' : view.status }); return;
      }
      // A renewal that met a passing fault waits out its backoff: starts and returns within it try nothing.
      if (renewal.failures > 0 && now() < renewal.retryAt && keeping()) { set({ status: 'on', retrying: true }); return; }
      const fault = (error: unknown) => {
        if (!keeping() || !transientPushFailure(error)) return false;
        renewal = { failures: renewal.failures + 1, retryAt: now() + renewalBackoffMs(renewal.failures + 1) };
        set({ status: 'on', retrying: true });
        return true;
      };
      const browser = relay.device || keeping() ? await current() : (await registration(), null);
      let backed = browser;
      if (renewPush(relay, browserPush(browser), wanted(), ports.facts().permission) && relay.publicKey) {
        try {
          const target = await registration();
          if (target) { await subscribeWith(target, relay.publicKey, browser); backed = await current(); }
        } catch (error) {
          // A passing fault keeps push on and tries again at a later start or return, after a backoff that grows to a bound. A refusal is
          // not tried again by itself: the page forgets the choice, so it says push is off with the tap that turns it on.
          if (fault(error)) return;
          remember(false);
        }
      }
      const action = reconcilePush(relay, browserPush(backed), { locale: settings.locale(), paused: settings.paused(), hidePreviews: settings.hidePreviews() });
      try {
        if (action === 'forget') relay = await ports.relay.unsubscribe();
        else if (action === 'save' && backed) relay = await ports.relay.subscribe(request(backed));
        else if (action === 'resubscribe' && relay.publicKey) { const target = await registration(); if (target) await subscribeAgain(target, relay.publicKey, backed); }
      } catch (error) { if (fault(error)) return; /* Otherwise the next start tries again; the Relay's record stays as it was. */ }
      renewal = { failures: 0, retryAt: 0 };
      // A device the Relay keeps a subscription of was turned on here, before this page remembered the choice too.
      if (relay.device) remember(true);
      set({ status: relay.device ? 'on' : 'off' });
    },
    /** The one tap: the permission first, while the tap is the person's gesture, then the subscription. */
    async enable(): Promise<void> {
      const asking = ports.requestPermission();
      set({ status: 'working' });
      const permission = await asking.catch(() => 'default' as NotificationPermission);
      if (permission !== 'granted') { set(permission === 'denied' ? { status: 'failed', failure: 'denied' } : { status: 'off' }); return; }
      try {
        relay ??= await ports.relay.device();
        const target = await registration();
        if (!relay.publicKey || !target) { set({ status: 'failed', failure: 'subscribe' }); return; }
        await subscribeWith(target, relay.publicKey, await target.pushManager.getSubscription().catch(() => null));
        remember(true); renewal = { failures: 0, retryAt: 0 };
        set({ status: 'on' });
      } catch (error) {
        set({ status: 'failed', failure: error instanceof Error && error.name === 'PushRequestError' ? 'relay' : 'subscribe' });
      }
    },
    /** Turns push off on this device: the Relay forgets it, and the browser drops its subscription. */
    async disable(): Promise<void> {
      set({ status: 'working' });
      try { relay = await ports.relay.unsubscribe(); } catch { set({ status: 'on' }); return; }
      remember(false);
      await (await current())?.unsubscribe().catch(() => false);
      set({ status: 'off' });
    },
    /** Tells the Relay this device's language or a switch changed, while push is on. */
    async sync(): Promise<void> {
      if (view.status !== 'on') return;
      const browser = await current();
      if (!browser) return;
      try { relay = await ports.relay.subscribe(request(browser)); } catch { /* Told again at the next start. */ }
      set({});
    },
  };
}
