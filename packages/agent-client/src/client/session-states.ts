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
export interface SessionResidency { resident: boolean; openFailure?: string }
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
}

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
  private readonly listeners = new Set<(view: SessionStatesView) => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly now: () => number = Date.now) {}

  apply(frame: SessionStatesFrame): void {
    const at = this.now();
    if (frame.snapshot) { this.hosts.clear(); this.entries.clear(); }
    for (const host of frame.hosts ?? []) {
      this.hosts.set(host.hostId, { online: host.online, ...(host.confirmedAgeMs === undefined ? {} : { confirmedAt: at - host.confirmedAgeMs }), ...(host.reconnectingMs === undefined ? {} : { reconnectingUntil: at + host.reconnectingMs }) });
    }
    for (const { hostId, providerId, nativeSessionId, state, updatedAt, ageMs, replyAt, preview, resident, openFailure } of frame.states ?? []) {
      const id = key({ hostId, providerId, nativeSessionId });
      this.entries.set(id, { state, ...(updatedAt === undefined ? {} : { updatedAt }), changedAt: at - ageMs, ...(resident ? { resident } : {}), ...(openFailure ? { openFailure } : {}) });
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
      host: hostId => { const host = this.hosts.get(hostId); return host && { online: host.online, ...(!host.online && host.reconnectingUntil !== undefined && this.now() < host.reconnectingUntil ? { reconnecting: true as const } : {}) }; } };
  }

  subscribe(listener: (view: SessionStatesView) => void): () => void {
    this.listeners.add(listener);
    listener(this.view());
    return () => { this.listeners.delete(listener); if (!this.listeners.size) { clearTimeout(this.timer); this.timer = undefined; } };
  }

  dispose(): void {
    clearTimeout(this.timer); this.timer = undefined;
    this.listeners.clear(); this.hosts.clear(); this.entries.clear(); this.replies.clear();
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
    const entry = this.entries.get(key(session)), listed = entry && this.now() - this.confirmedAt(entry, host) <= SESSION_STATE_STALE_MS;
    if (listed) return { resident: entry.resident === true, ...(entry.openFailure ? { openFailure: entry.openFailure } : {}) };
    return host.confirmedAt !== undefined && this.now() - host.confirmedAt <= SESSION_STATE_STALE_MS ? { resident: false } : undefined;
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
