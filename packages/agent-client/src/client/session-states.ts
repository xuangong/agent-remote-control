import { SESSION_STATE_STALE_MS, type SessionActivityState, type SessionChannelServerMessage } from '@orchardworks/agent-remote-protocol';

export type SessionStatesFrame = Extract<SessionChannelServerMessage, { type: 'session_states' }>;
/** offline: the session's Host is not connected. unknown: no state confirmed recently enough to trust. */
export type SharedSessionState = SessionActivityState | 'unknown' | 'offline';
export interface SessionStateRef { hostId: string; providerId: string; nativeSessionId: string }
export interface SessionReply { replyAt: number; preview: string }
/**
 * What the page knows of one session: its state, and the facts of its Host's Controller that decide its presence. `resident`: the runtime is open now;
 * `openFailure`: the code of the failure that keeps it from opening. Both are absent while the state is unknown or the Host is away.
 */
export interface SharedSessionReading { state: SharedSessionState; updatedAt?: number; resident?: true; openFailure?: string }
/** `waking`: this page shows the session, which has its Host open the runtime, and the Host has not yet reported it resident or failing (bot-presence P20). */
export interface SessionResidency { resident: boolean; openFailure?: string; waking?: true }
export interface SessionStatesView {
  state(session: SessionStateRef): SharedSessionReading;
  /**
   * Whether the session's runtime is open on its Host and why it cannot be opened, as the Host's Controller last reported; undefined while the Host is away
   * or has not confirmed its states recently. A session its confirmed Host does not list is not open.
   */
  residency(session: SessionStateRef): SessionResidency | undefined;
  /** The session's latest reply, when its Host reported it; kept after the state goes away, since it describes the past. */
  reply(session: SessionStateRef): SessionReply | undefined;
  /** Whether a Host is connected, as the Relay last said; undefined before it said anything about that Host. */
  host(hostId: string): { online: boolean; reconnecting?: true } | undefined;
  /** What the live conversation this page shows of the session says of it (`ShownSession.live`), while it is live; it outranks the Relay's report. */
  shown?(session: SessionStateRef): SessionActivityState | undefined;
  /**
   * This page shows the session's conversation (conversation-column V27, bot-presence P20). Answers the show, which the conversation keeps while it is on screen.
   */
  open?(session: SessionStateRef): ShownSession;
}
/**
 * A conversation this page shows. While it is live its own activity is the session's state on this page (`live`), so every surface that reads the
 * states, the header's presence and the conversation's "writing" line among them, says the same at the same moment; while it is not, the Relay's
 * report is. And a shown session's runtime is opened and kept: until its Host reports the runtime resident or failing, `residency` says `waking`. A
 * session resident when shown, or seen resident during the show, is not waking again (the owner let it sleep while it was shown) until its Host goes
 * away and comes back, after which the show opens it again.
 */
export interface ShownSession {
  /** The live conversation's activity, or undefined while it is not live (connecting, reattaching, refused). */
  live(activity: ShownActivity | undefined): void;
  /** The conversation left the screen. */
  end(): void;
}
/** What a live conversation says of its session: its agent's status, `background` while its turn ended and its background work runs (`sessionStateWithBackground`). */
export type ShownActivity = 'starting' | 'idle' | 'running' | 'waiting' | 'failed' | 'closed' | 'background';
const SHOWN_STATES: Readonly<Record<ShownActivity, SessionActivityState>> = { starting: 'running', running: 'running', waiting: 'waiting', idle: 'idle', closed: 'idle', failed: 'failed', background: 'background' };

const key = (session: SessionStateRef) => JSON.stringify([session.hostId, session.providerId, session.nativeSessionId]);

/**
 * The session states the Relay shares, in this page's clock. A state counts as long as its Host confirmed it within
 * SESSION_STATE_STALE_MS, by changing it or by confirming all its states; after that it reads as unknown.
 */
export class SessionStateStore {
  private readonly hosts = new Map<string, { online: boolean; confirmedAt?: number; reconnectingUntil?: number }>();
  private readonly entries = new Map<string, { state: SessionActivityState; updatedAt?: number; changedAt: number; resident?: true; openFailure?: string }>();
  /** The latest reply of each session this page has heard of, the most recently reported last. */
  private readonly replies = new Map<string, SessionReply>();
  /** The sessions this page shows: how many conversations show each and what the live one says; and those the Host reported resident or failing since. */
  private readonly shows = new Map<string, { count: number; live?: SessionActivityState }>();
  private readonly woken = new Set<string>();
  private readonly listeners = new Set<(view: SessionStatesView) => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly now: () => number = Date.now) {}

  apply(frame: SessionStatesFrame): void {
    const at = this.now();
    if (frame.snapshot) { this.hosts.clear(); this.entries.clear(); }
    for (const host of frame.hosts ?? []) {
      // A Host that went away ended every runtime it held: the shown sessions' next opens wake them again.
      if (!host.online) for (const id of this.woken) if ((JSON.parse(id) as string[])[0] === host.hostId) this.woken.delete(id);
      this.hosts.set(host.hostId, { online: host.online, ...(host.confirmedAgeMs === undefined ? {} : { confirmedAt: at - host.confirmedAgeMs }), ...(host.reconnectingMs === undefined ? {} : { reconnectingUntil: at + host.reconnectingMs }) });
    }
    for (const { hostId, providerId, nativeSessionId, state, updatedAt, ageMs, replyAt, preview, resident, openFailure } of frame.states ?? []) {
      const id = key({ hostId, providerId, nativeSessionId });
      this.entries.set(id, { state, ...(updatedAt === undefined ? {} : { updatedAt }), changedAt: at - ageMs, ...(resident ? { resident } : {}), ...(openFailure ? { openFailure } : {}) });
      if (this.shows.has(id) && (resident || openFailure)) this.woken.add(id);
      const known = this.replies.get(id);
      if (replyAt === undefined || preview === undefined || known && (known.replyAt > replyAt || known.replyAt === replyAt && known.preview === preview)) continue;
      this.replies.delete(id); this.replies.set(id, { replyAt, preview });
      if (this.replies.size > 4096) this.replies.delete(this.replies.keys().next().value!);
    }
    for (const removed of frame.removed ?? []) this.entries.delete(key(removed));
    this.notify();
  }

  view(): SessionStatesView {
    return { state: session => this.state(session), residency: session => this.residency(session), reply: session => { const reply = this.replies.get(key(session)); return reply && { ...reply }; },
      host: hostId => { const host = this.hosts.get(hostId); return host && { online: host.online, ...(!host.online && host.reconnectingUntil !== undefined && this.now() < host.reconnectingUntil ? { reconnecting: true as const } : {}) }; },
      shown: session => this.shows.get(key(session))?.live, open: session => this.open(session) };
  }

  private open(session: SessionStateRef): ShownSession {
    const id = key(session);
    // A show changes what the page reads only through the state and residency it gives; listeners hear only such a change.
    const change = (apply: () => void) => {
      const reading = () => JSON.stringify([this.shows.get(id)?.live, this.residency(session)]), before = reading();
      apply();
      if (reading() !== before) this.notify();
    };
    change(() => {
      const entry = this.entries.get(id), shown = this.shows.get(id);
      if (shown) shown.count += 1; else this.shows.set(id, { count: 1 });
      if (entry?.resident || entry?.openFailure) this.woken.add(id);
    });
    let ended = false;
    return {
      live: activity => {
        const current = this.shows.get(id), next = activity === undefined ? undefined : SHOWN_STATES[activity];
        if (ended || !current || current.live === next) return;
        change(() => { if (next === undefined) delete current.live; else current.live = next; });
      },
      end: () => {
        if (ended) return;
        ended = true;
        const current = this.shows.get(id);
        if (current && current.count > 1) { current.count -= 1; return; }
        change(() => { this.shows.delete(id); this.woken.delete(id); });
      },
    };
  }

  subscribe(listener: (view: SessionStatesView) => void): () => void {
    this.listeners.add(listener);
    listener(this.view());
    return () => { this.listeners.delete(listener); if (!this.listeners.size) { clearTimeout(this.timer); this.timer = undefined; } };
  }

  dispose(): void {
    clearTimeout(this.timer); this.timer = undefined;
    this.listeners.clear(); this.hosts.clear(); this.entries.clear(); this.replies.clear(); this.shows.clear(); this.woken.clear();
  }

  private state(session: SessionStateRef): SharedSessionReading {
    const host = this.hosts.get(session.hostId);
    if (!host) return { state: 'unknown' };
    if (!host.online) return { state: 'offline' };
    const entry = this.entries.get(key(session));
    if (!entry || this.now() - this.confirmedAt(entry, host) > SESSION_STATE_STALE_MS) return { state: 'unknown' };
    return { state: entry.state, ...(entry.updatedAt === undefined ? {} : { updatedAt: entry.updatedAt }), ...(entry.resident ? { resident: entry.resident } : {}), ...(entry.openFailure ? { openFailure: entry.openFailure } : {}) };
  }

  private residency(session: SessionStateRef): SessionResidency | undefined {
    const host = this.hosts.get(session.hostId);
    if (!host?.online) return undefined;
    const id = key(session), entry = this.entries.get(id), listed = entry && this.now() - this.confirmedAt(entry, host) <= SESSION_STATE_STALE_MS;
    const waking = this.shows.has(id) && !this.woken.has(id);
    const reported: SessionResidency | undefined = listed ? { resident: entry.resident === true, ...(entry.openFailure ? { openFailure: entry.openFailure } : {}) }
      : host.confirmedAt !== undefined && this.now() - host.confirmedAt <= SESSION_STATE_STALE_MS || waking ? { resident: false } : undefined;
    return reported && !reported.resident && !reported.openFailure && waking ? { ...reported, waking: true } : reported;
  }

  private confirmedAt(entry: { changedAt: number }, host: { confirmedAt?: number }): number {
    return Math.max(entry.changedAt, host.confirmedAt ?? -Infinity);
  }

  private notify(): void {
    const view = this.view();
    for (const listener of [...this.listeners]) listener(view);
    this.schedule();
  }

  /** Listeners learn when the next trusted state turns unknown. */
  private schedule(): void {
    clearTimeout(this.timer); this.timer = undefined;
    if (!this.listeners.size) return;
    const at = this.now();
    let next = Infinity;
    for (const host of this.hosts.values()) if (!host.online && host.reconnectingUntil !== undefined && host.reconnectingUntil > at && host.reconnectingUntil < next) next = host.reconnectingUntil;
    for (const [id, entry] of this.entries) {
      const host = this.hosts.get((JSON.parse(id) as string[])[0]!);
      if (!host?.online) continue;
      const expiry = this.confirmedAt(entry, host) + SESSION_STATE_STALE_MS;
      if (expiry > at && expiry < next) next = expiry;
    }
    if (next !== Infinity) this.timer = setTimeout(() => this.notify(), next - at + 1);
  }
}
