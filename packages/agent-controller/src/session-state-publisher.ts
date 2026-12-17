import { SESSION_STATE_CONFIRMATION_MS, SESSION_STATE_LIMIT, SESSION_STATE_STALE_MS, sessionStateWithBackground, type AgentBackgroundTask, type AgentChildSession, type HostSessionState, type HostSessionStates, type SessionActivityState } from '@orchardworks/agent-remote-protocol';

export interface SessionStateCatalog {
  readonly providerId: string;
  /** The states a provider's own catalog reports; sessions without one are left out. */
  read(): Promise<HostSessionState[]>;
}
export interface SessionStateSources {
  /** Sessions this Controller holds open, read from memory. */
  live(): HostSessionState[];
  /** The enabled providers' catalogs, read from the native agents. */
  catalogs(): readonly SessionStateCatalog[];
  /** A session's latest reply, when known; it travels with the session's state. */
  replies?(session: Pick<HostSessionState, 'providerId' | 'nativeSessionId'>): { replyAt: number; preview: string } | undefined;
  /**
   * The sessions whose latest reply this Controller remembers. One that is neither open nor in a catalog's states is reported idle with it:
   * a session the Controller does not hold runs no turn of its, and its chat still shows its last message (a dormant bot's).
   */
  remembered?(): Iterable<Pick<HostSessionState, 'providerId' | 'nativeSessionId'> & { replyAt: number }>;
  /** The code of the failure that keeps a session from opening, while it lasts; it travels with the session's state and clears with it. */
  openFailures?(session: Pick<HostSessionState, 'providerId' | 'nativeSessionId'>): string | undefined;
}
export interface SessionStatePublisherOptions {
  liveIntervalMs?: number;
  confirmationMs?: number;
  /** A catalog that reported nothing beyond the open sessions is read again only after this long. */
  quietCatalogMs?: number;
  now?(): number;
}
export interface SessionStatePublisher {
  snapshot(): HostSessionState[];
  subscribe(listener: (report: HostSessionStates) => void): () => void;
}

/** What an open session's agent manager reports about its work. */
export interface LiveSessionFacts { closed: boolean; connected: boolean; pendingInteractions: number; status: string; activeTurn: boolean;
  /** The work its CLI runs beside its turns, as its runtime reports it (`runtimeInfo.backgroundTasks`). */
  childSessions?: readonly AgentChildSession[];
  backgroundTasks?: readonly Pick<AgentBackgroundTask, 'status'>[] }
/** The state an open session's turn shows, or undefined while it is closed or out of touch with its agent; its background work is read apart (`sessionStateWithBackground`). */
export function liveSessionState(facts: LiveSessionFacts): Exclude<SessionActivityState, 'background'> | undefined {
  if (facts.closed || !facts.connected) return undefined;
  if (facts.pendingInteractions > 0 || facts.status === 'waiting') return 'waiting';
  if (facts.status === 'failed') return 'failed';
  if (facts.status === 'running' || facts.status === 'starting' || facts.activeTurn) return 'running';
  return facts.status === 'idle' ? 'idle' : undefined;
}

/**
 * The state an open session reports to the Relay: its turn's state, except that a turn that ended while its CLI's background work still runs is
 * `background` until the last of that work ends (conversation-column V28). One rule over the runtime’s background tasks and live children.
 */
export function reportedSessionState(facts: LiveSessionFacts): SessionActivityState | undefined {
  const state = liveSessionState(facts);
  return state && sessionStateWithBackground(state, facts.backgroundTasks, facts.childSessions);
}

/** A request for the person is shown (`waiting`) but nothing is pending at the CLI: the card cannot be answered. */
export const staleWaiting = (facts: LiveSessionFacts): boolean => !facts.closed && facts.connected && facts.status === 'waiting' && facts.pendingInteractions === 0;

/**
 * How often open sessions are checked. A turn a message from anywhere starts shows as working on every page within about this long plus
 * the Relay's push (a few ms): at 2 s the check was the slowest hop of a send from another device (IM audit G3).
 */
export const LIVE_INTERVAL_MS = 500;

const key = (state: Pick<HostSessionState, 'providerId' | 'nativeSessionId'>) => JSON.stringify([state.providerId, state.nativeSessionId]);
const same = (left: HostSessionState, right: HostSessionState) => left.state === right.state && left.updatedAt === right.updatedAt
  && left.replyAt === right.replyAt && left.preview === right.preview && left.resident === right.resident && left.openFailure === right.openFailure && left.staleWaiting === right.staleWaiting;

/**
 * Reports session states for the Relay to share: open sessions are checked twice a second and their changes
 * sent at once; provider catalogs are read about once a minute, which also confirms every state. Catalog states not
 * read again in time are dropped, so they become unknown instead of stale. Runs only while someone listens.
 */
export function createSessionStatePublisher(sources: SessionStateSources, options: SessionStatePublisherOptions = {}): SessionStatePublisher {
  const liveIntervalMs = options.liveIntervalMs ?? LIVE_INTERVAL_MS;
  const confirmationMs = options.confirmationMs ?? SESSION_STATE_CONFIRMATION_MS;
  const quietCatalogMs = options.quietCatalogMs ?? 10 * confirmationMs;
  const now = options.now ?? Date.now;
  const listeners = new Set<(report: HostSessionStates) => void>();
  const catalogs = new Map<string, { states: HostSessionState[]; readAt: number; nextReadAt: number }>();
  let published = new Map<string, HostSessionState>();
  let liveTimer: ReturnType<typeof setInterval> | undefined, confirmTimer: ReturnType<typeof setInterval> | undefined;
  let confirming: Promise<void> | undefined;

  function live(): HostSessionState[] {
    try { return sources.live(); } catch { return []; }
  }
  function current(): Map<string, HostSessionState> {
    const merged = new Map<string, HostSessionState>(), at = now();
    for (const catalog of catalogs.values()) if (at - catalog.readAt < SESSION_STATE_STALE_MS) for (const state of catalog.states) merged.set(key(state), state);
    // An open session knows its state better than its catalog does; the catalog may still know when it last changed.
    for (const state of live()) {
      const updatedAt = state.updatedAt ?? merged.get(key(state))?.updatedAt;
      merged.set(key(state), { ...state, ...(updatedAt === undefined ? {} : { updatedAt }), resident: true });
    }
    if (sources.remembered) {
      let remembered: Iterable<Pick<HostSessionState, 'providerId' | 'nativeSessionId'> & { replyAt: number }>;
      try { remembered = sources.remembered(); } catch { remembered = []; }
      for (const { providerId, nativeSessionId, replyAt } of remembered) {
        const id = key({ providerId, nativeSessionId });
        if (!merged.has(id)) merged.set(id, { providerId, nativeSessionId, state: 'idle', updatedAt: replyAt });
      }
    }
    const kept = merged.size <= SESSION_STATE_LIMIT ? merged
      : new Map([...merged].sort(([, a], [, b]) => (b.updatedAt ?? Infinity) - (a.updatedAt ?? Infinity)).slice(0, SESSION_STATE_LIMIT));
    if (sources.replies) for (const [id, state] of kept) {
      let reply: ReturnType<NonNullable<SessionStateSources['replies']>>;
      try { reply = sources.replies(state); } catch { reply = undefined; }
      if (reply) kept.set(id, { ...state, replyAt: reply.replyAt, preview: reply.preview });
    }
    // A session that is not open and cannot be opened says why; an open session needs no reason.
    if (sources.openFailures) for (const [id, state] of kept) {
      if (state.resident) continue;
      let code: string | undefined;
      try { code = sources.openFailures(state); } catch { code = undefined; }
      if (code) kept.set(id, { ...kept.get(id)!, openFailure: code });
    }
    return kept;
  }
  function emit(report: HostSessionStates) {
    for (const listener of [...listeners]) { try { listener(report); } catch { /* A failed delivery only affects its listener. */ } }
  }
  function sendChanges() {
    if (!listeners.size) return;
    const next = current(), states: HostSessionState[] = [], removed: NonNullable<HostSessionStates['removed']> = [];
    for (const [id, state] of next) { const previous = published.get(id); if (!previous || !same(previous, state)) states.push(state); }
    for (const [id, state] of published) if (!next.has(id)) removed.push({ providerId: state.providerId, nativeSessionId: state.nativeSessionId });
    published = next;
    if (states.length || removed.length) emit({ full: false, states, ...(removed.length ? { removed } : {}) });
  }
  async function readCatalogs() {
    const open = new Set(live().map(key)), enabled = sources.catalogs();
    for (const providerId of catalogs.keys()) if (!enabled.some(catalog => catalog.providerId === providerId)) catalogs.delete(providerId);
    await Promise.all(enabled.map(async catalog => {
      const previous = catalogs.get(catalog.providerId);
      if (previous && previous.nextReadAt > now()) return;
      try {
        const states = await catalog.read(), at = now();
        const informative = states.some(state => !open.has(key(state)));
        catalogs.set(catalog.providerId, { states, readAt: at, nextReadAt: at + (informative ? 0 : quietCatalogMs) });
      } catch {
        // The previous reading stays until it is too old to trust.
        if (previous) previous.nextReadAt = 0;
      }
    }));
  }
  function confirm(): Promise<void> {
    return confirming ??= readCatalogs().catch(() => undefined).then(() => {
      if (!listeners.size) return;
      published = current();
      emit({ full: true, states: [...published.values()] });
    }).finally(() => { confirming = undefined; });
  }
  function start() {
    liveTimer = setInterval(sendChanges, liveIntervalMs);
    confirmTimer = setInterval(() => void confirm(), confirmationMs);
    liveTimer.unref?.(); confirmTimer.unref?.();
    void confirm();
  }
  function stop() {
    clearInterval(liveTimer); clearInterval(confirmTimer);
    liveTimer = confirmTimer = undefined;
  }
  return {
    snapshot() { published = current(); return [...published.values()]; },
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) start();
      return () => { if (listeners.delete(listener) && !listeners.size) stop(); };
    },
  };
}
