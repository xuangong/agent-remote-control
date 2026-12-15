import { pushReminderKind, pushTag, type PushLocale } from '@orchardworks/agent-remote-protocol';
import type { SessionObservation } from './tracking-state.js';
import type { SessionEntry } from './session-tree.js';
import { sessionKey } from './session-tree.js';
import type { WorkbenchMode } from './workbench-mode.js';
import { reminderAppearance, windowSessionAddress } from './reminder-notification.js';

type Reminder = 'idle' | 'waiting';
/** Whether a session's reminder of this kind may show: its assistant's or its group's mute and notifications decide. */
export type ReminderRule = (key: string, reminder: Reminder) => boolean;
interface NotificationClickScope { mode: WorkbenchMode; lifetime: object }
interface DeliveredNotification { key: string; admission?: symbol; clickScope: NotificationClickScope }
/**
 * Who a reminder of a session comes from and where a click on it goes: the assistant's name (a staff bot's need names its chief, with
 * the bot as `member`, and takes the chief's `tag`), the start of its unread reply while the device shows previews, and the conversation's
 * address. Without one a session speaks as its title and opens in Window mode.
 */
export interface ReminderSender { name: string; member?: string; text?: string; url: string; tag?: string }
export type ReminderSenders = (session: SessionEntry, reminder: Reminder) => ReminderSender;
/** The service worker registration as the page shows a notification through it, so the installed app owns the notification. */
export interface NotificationRegistration {
  showNotification(title: string, options: NotificationOptions): Promise<void>;
  getNotifications(filter?: { tag?: string }): Promise<readonly { readonly data: unknown; close(): void }[]>;
}
/** This page's service worker registration, where the browser has one. */
export async function pageRegistration(): Promise<NotificationRegistration | undefined> {
  const workers = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker;
  if (!workers?.getRegistration) return undefined;
  const found = await workers.getRegistration().catch(() => undefined);
  return found && typeof found.showNotification === 'function' ? found as unknown as NotificationRegistration : undefined;
}
const ledgerKey = 'agent-remote:notification-receipts';
/** The lock a page holds for each chat it shows while it is visible, named by the account's scope and the chat. */
const onScreenLock = (id: string) => `arc:notification-on-screen:${id}`;
/** How many shown reminders a page keeps claiming; the persisted ledger answers for older ones. */
const heldClaimLimit = 256;

async function fingerprint(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Product attention follows live activity, independently of Track visibility/read receipts. */
export class SessionAttentionNotifications {
  private readonly observations = new Map<string, SessionObservation>();
  private readonly displayed = new Set<string>();
  private readonly routes = new Map<string, () => void>();
  private readonly notifications = new Map<Notification, DeliveredNotification>();
  /** The notifications this page showed through the service worker: their tag and the time that names them among the tag's. */
  private readonly workerShown = new Map<string, DeliveredNotification & { at: number }>();
  private senders: ReminderSenders = session => ({ name: session.title, url: windowSessionAddress(session) });
  private readonly claims: (() => void)[] = [];
  private readonly defaultClickScope: NotificationClickScope = { mode: 'bot', lifetime: {} };
  private eligible: Map<string, symbol> | undefined;
  private disposed = false;
  private admits: ReminderRule = () => true;
  /** The chats this page shows, and the on-screen locks it holds for them while it is visible. */
  private onScreenKeys = new Set<string>();
  private readonly onScreenHeld = new Map<string, () => void>();
  private readonly visibilityChanged = () => this.holdOnScreen();
  constructor(private readonly scope: string, private readonly enabled: () => boolean,
    private readonly open: (session: SessionEntry) => void,
    private readonly clickScope: () => NotificationClickScope = () => this.defaultClickScope,
    private readonly locale: () => PushLocale = () => 'en',
    private readonly registration: () => Promise<NotificationRegistration | undefined> = pageRegistration) {
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.visibilityChanged);
  }

  /**
   * The chats this page shows on screen. While the page is visible it holds a lock for each that every page of this browser sees, so
   * no page reminds of a chat the person is reading in any visible tab or window, as an IM app does; a hidden page holds none.
   */
  setOnScreen(sessions: readonly Parameters<typeof sessionKey>[0][]): void {
    this.onScreenKeys = new Set(sessions.map(sessionKey));
    this.holdOnScreen();
  }

  private pageVisible(): boolean { return typeof document === 'undefined' || document.visibilityState !== 'hidden'; }

  private holdOnScreen(): void {
    const wanted = this.disposed || !this.pageVisible() ? new Set<string>() : this.onScreenKeys;
    for (const [key, release] of this.onScreenHeld) if (!wanted.has(key)) { release(); this.onScreenHeld.delete(key); }
    if (typeof navigator === 'undefined' || !navigator.locks || !crypto.subtle) return;
    for (const key of wanted) {
      if (this.onScreenHeld.has(key)) continue;
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      this.onScreenHeld.set(key, release);
      void fingerprint(`${this.scope}:${key}`).then(id => {
        if (this.onScreenHeld.get(key) !== release) return;
        return navigator.locks.request(onScreenLock(id), { mode: 'shared' }, () => held);
      }).catch(() => { /* This page's own check still keeps it from reminding of what it shows. */ });
    }
  }

  /** Whether a visible page of this browser, this one included, shows the chat now. */
  private async onScreenAnywhere(key: string): Promise<boolean> {
    if (this.pageVisible() && this.onScreenKeys.has(key)) return true;
    if (typeof navigator === 'undefined' || !navigator.locks || !crypto.subtle) return false;
    const name = onScreenLock(await fingerprint(`${this.scope}:${key}`));
    return !!(await navigator.locks.query()).held?.some(lock => lock.name === name);
  }

  /** The rule each reminder passes before it shows (mute and per-group notifications); every reminder shows without one. */
  setReminderRule(rule: ReminderRule): void { this.admits = rule; }
  /** Who each reminder comes from and where it opens; a session speaks as its title without one. */
  setReminderSenders(senders: ReminderSenders): void { this.senders = senders; }

  setEligible(sessions: readonly SessionEntry[]): void {
    const keys = new Set(sessions.map(sessionKey));
    const next = new Map<string, symbol>();
    for (const key of keys) next.set(key, this.eligible?.get(key) ?? Symbol(key));
    this.eligible = next;
    for (const key of this.observations.keys()) if (!keys.has(key)) this.observations.delete(key);
    for (const [notification, delivered] of this.notifications) if (!this.acceptsClick(delivered)) {
      notification.close(); this.notifications.delete(notification);
    }
    this.closeWorkerShown(delivered => !this.acceptsClick(delivered));
  }

  /** Closes the notifications this page showed through the service worker that `stale` names, leaving any other of their tag. */
  private closeWorkerShown(stale: (delivered: DeliveredNotification) => boolean): void {
    const closing = [...this.workerShown].filter(([, delivered]) => stale(delivered));
    if (!closing.length) return;
    for (const [tag] of closing) this.workerShown.delete(tag);
    void this.registration().then(async registration => {
      for (const [tag, delivered] of closing) for (const found of await registration?.getNotifications({ tag }) ?? []) {
        if ((found.data as { at?: unknown } | null)?.at === delivered.at) found.close();
      }
    }).catch(() => undefined);
  }

  private accepts(key: string, admission?: symbol): boolean {
    return !this.disposed && (!this.eligible || this.eligible.has(key) && (!admission || this.eligible.get(key) === admission));
  }

  private acceptsClick(delivered: DeliveredNotification): boolean {
    const current = this.clickScope();
    return !this.disposed && this.enabled() && delivered.clickScope.lifetime === current.lifetime
      && delivered.clickScope.mode === current.mode
      && (current.mode === 'window' || this.accepts(delivered.key, delivered.admission));
  }

  setDisplayed(sessions: readonly SessionEntry[]): void {
    const keys = new Set(sessions.map(sessionKey));
    for (const [key, release] of this.routes) if (!keys.has(key)) { release(); this.routes.delete(key); }
    this.displayed.clear();
    for (const key of keys) {
      this.displayed.add(key);
      if (!this.routes.has(key) && navigator.locks && crypto.subtle) {
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        this.routes.set(key, release);
        void fingerprint(`${this.scope}:${key}`).then(id => {
          if (this.disposed || this.routes.get(key) !== release) return;
          // Displaying tabs hold a shared route. Background observers cannot claim it.
          return navigator.locks.request(`arc:notification-route:${id}`, { mode: 'shared' }, () => held);
        }).catch(() => { /* Notification delivery can still use its browser tag. */ });
      }
    }
  }

  async observe(session: SessionEntry, next: SessionObservation): Promise<void> {
    const key = sessionKey(session), previous = this.observations.get(key);
    if (!this.accepts(key)) return;
    if (!this.enabled()) { this.observations.delete(key); return; }
    if (next.connection !== 'ready' || !next.activity) return;
    const admission = this.eligible?.get(key);
    const clickScope = this.clickScope();
    this.observations.set(key, next);
    const visibleResult = next.background?.status === 'visible' && (next.background.id !== previous?.background?.id || previous?.background?.status !== 'visible');
    if (!previous?.activity || next.activity === previous.activity && !visibleResult) return;
    if (next.activity === 'idle' && next.background?.status === 'silent') return;
    if (previous.cursor?.epoch !== next.cursor?.epoch) return;
    const reminder: Reminder | undefined = next.activity === 'waiting' ? 'waiting'
      // A turn that ended with background work running is finished only when the last of that work ends (conversation-column V28).
      : (previous.activity === 'running' || previous.activity === 'background' || visibleResult) && next.activity === 'idle' ? 'idle' : undefined;
    if (!reminder) return;
    // A cursor gives all observers the same identity without inventing a native turn ID.
    await this.deliver(session, key, reminder, JSON.stringify([this.scope, key, reminder, next.cursor]), !!next.cursor, admission, clickScope);
  }

  /**
   * A reminder decided from the states the Relay shares: `identity` names the transition the same way on every page of
   * this browser, so one notification shows for it.
   */
  async remind(session: SessionEntry, reminder: Reminder, identity: string): Promise<void> {
    const key = sessionKey(session);
    if (!this.accepts(key) || !this.enabled()) return;
    await this.deliver(session, key, reminder, JSON.stringify([this.scope, key, reminder, identity]), true, this.eligible?.get(key), this.clickScope());
  }

  private async deliver(session: SessionEntry, key: string, reminder: Reminder, identity: string, dedupe: boolean, admission: symbol | undefined, clickScope: NotificationClickScope): Promise<void> {
    if (!this.enabled() || !this.admits(key, reminder) || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    try {
      const id = crypto.subtle ? await fingerprint(identity) : identity;
      const claim = `arc:notification-shown:${id}`;
      const deliver = async () => {
        if (!this.accepts(key, admission) || !this.enabled() || this.clickScope().lifetime !== clickScope.lifetime || Notification.permission !== 'granted') return;
        // The person is reading the chat in a visible tab or window: nothing to remind them of.
        if (await this.onScreenAnywhere(key)) return;
        // Another page's ledger write can reach this page's storage after the receipts lock has passed here (WebKit), so the page
        // that shows a reminder also holds a lock named by it, which every page of this browser sees at once.
        if (dedupe && navigator.locks && (await navigator.locks.query()).held?.some(lock => lock.name === claim)) return;
        let receipts: string[] = [];
        try {
          const stored: unknown = JSON.parse(localStorage.getItem(ledgerKey) ?? '[]');
          if (Array.isArray(stored)) receipts = stored.filter((item): item is string => typeof item === 'string');
          if (dedupe && receipts.includes(id)) return;
        } catch { /* Browser tags still collapse active notifications if storage is blocked. */ }
        const sender = this.senders(session, reminder), kind = pushReminderKind(reminder), locale = this.locale();
        const { title, options } = reminderAppearance({ kind, name: sender.name, ...(sender.member ? { member: sender.member } : {}), ...(sender.text ? { text: sender.text } : {}), locale });
        const tag = sender.tag ?? pushTag({ hostId: session.hostId ?? 'local', providerId: session.providerId, nativeSessionId: session.nativeSessionId });
        const delivered = { key, admission, clickScope };
        const registration = await this.registration().catch(() => undefined);
        if (registration) {
          // The installed app owns it, as it owns a push: same format, same tag, and a click the service worker follows to `url`.
          const at = Date.now();
          await registration.showNotification(title, { ...options, tag, data: { url: sender.url, at, kind }, renotify: true } as NotificationOptions);
          this.workerShown.set(tag, { ...delivered, at });
        } else {
          // Only a browser without a service worker for this page (a development build) shows the page's own notification.
          const notification = new Notification(title, { ...options, tag });
          this.notifications.set(notification, delivered);
          notification.onclose = () => this.notifications.delete(notification);
          notification.onclick = () => {
            if (this.acceptsClick(delivered)) { window.focus(); this.open(session); }
            notification.close();
          };
        }
        // Only opaque, bounded deduplication receipts are persisted; never message contents.
        if (dedupe && crypto.subtle) try { localStorage.setItem(ledgerKey, JSON.stringify([...receipts, id].slice(-256))); } catch { /* Tag fallback. */ }
        if (dedupe && navigator.locks) await this.holdClaim(claim);
      };
      const once = () => navigator.locks ? navigator.locks.request('arc:notification-receipts', deliver) : deliver();
      if (this.displayed.has(key) || !navigator.locks || !crypto.subtle) await once();
      else {
        const route = await fingerprint(`${this.scope}:${key}`);
        await navigator.locks.request(`arc:notification-route:${route}`, { ifAvailable: true }, lock => lock ? once() : undefined);
      }
    } catch { /* Denial or unavailable platform delivery must never interrupt the session. */ }
  }

  /** Holds the claim on a shown reminder until it is among the oldest past the limit or the notifier is disposed; resolves once granted. */
  private holdClaim(name: string): Promise<void> {
    return new Promise<void>(granted => {
      void navigator.locks.request(name, () => new Promise<void>(release => {
        this.claims.push(release);
        while (this.claims.length > heldClaimLimit) this.claims.shift()!();
        granted();
      }));
    });
  }

  dispose(): void {
    this.disposed = true;
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.visibilityChanged);
    this.holdOnScreen();
    for (const release of this.claims.splice(0)) release();
    for (const release of this.routes.values()) release();
    this.routes.clear(); this.observations.clear();
    for (const notification of this.notifications.keys()) notification.close();
    this.notifications.clear();
    this.closeWorkerShown(() => true);
  }
}
