import { createHash } from 'node:crypto';

import type { AgentNativeTimelineFollow, ProviderObservation } from '@orchardworks/agent-provider-sdk';

/**
 * The transcript watcher (history-backfill.md): follows every native session's transcript as it is written and appends what is new to
 * the session's journal, so search finds every message written since the watcher began and any session opens from its journal. Old
 * history is never read: a session first seen starts at the transcript's current end, unless it was created after the watcher began,
 * in which case it is read from its start (all of it is new).
 *
 * Contract.
 * - The sessions are listed every `listMs` (a listing can be costly: Claude Code's reads every transcript's head). Each pass (every
 *   `pollMs`) follows the sessions active within `activeMs` and those whose listed update time moved since this process last followed
 *   them (all of them at the first pass); a dormant session is seen at the next listing. A follow reads only what was
 *   written since the session's cursor (`followNativeTimeline`), at most `maxBytes` a call, again at once while `more`.
 * - A session a runtime publishes now is not followed: its publication appends what it writes. Its cursor moves to the transcript's
 *   end, so nothing is appended twice once it is released.
 * - New complete items are appended to the journal (`append`); the cursor is saved only after the Relay holds them, so a restart
 *   resumes at the first item it does not hold, and an append that fails is tried again from the same cursor.
 * - `reset` (a transcript rewritten, a branch switch, a compaction): the cursor moves to the end; what was rewritten reaches the
 *   journal when the session is next opened, whose window replaces it.
 * - Reach: the time the watcher began (kept in the ledger) is reported to the Relay, which answers it with every search as the time
 *   back to which every chat is searched.
 *
 * Ports: the session listing, the provider's follow, whether a runtime publishes a session, the append, the ledger, a clock and a
 * scheduler. Memory: no cursor is held between passes (the ledger keeps them on disk); a pass holds one follow call's bytes and observations.
 */
export interface WatchedSession { providerId: string; nativeSessionId: string; createdAt: number; updatedAt: number }

export interface WatcherLedger {
  /** When the watcher first began on this Controller; set once. */
  coveredSince(): number | undefined;
  setCoveredSince(at: number): void;
  /**
   * The saved cursor of a session: `none` when it was never followed; `lost` when a cursor was saved but no saved copy can be read
   * (it is then read again from the transcript's start, which the idempotent extend makes safe: nothing is skipped or added twice).
   */
  cursor(sessionKey: string): { state: 'none' } | { state: 'saved'; cursor: string } | { state: 'lost' };
  setCursor(sessionKey: string, cursor: string): void;
}

export interface TranscriptWatcherPorts {
  sessions(): Promise<readonly WatchedSession[]>;
  follow(session: WatchedSession, options: { cursor?: string; fromStart?: true; maxBytes: number }): Promise<AgentNativeTimelineFollow>;
  /** Whether a runtime publishes the session now. */
  published(sessionKey: string): boolean;
  /** Appends whole items to the session's journal; resolves when the Relay holds them, rejects otherwise. */
  append(session: WatchedSession, observations: readonly ProviderObservation[]): Promise<void>;
  granted(): boolean;
  reportReach(reach: number): void;
  ledger: WatcherLedger;
  now(): number;
  schedule(callback: () => void, delayMs: number): unknown;
  cancel(timer: unknown): void;
}

export interface TranscriptWatcherLimits { pollMs: number; listMs: number; activeMs: number; maxBytes: number }
export const TRANSCRIPT_WATCHER_LIMITS: TranscriptWatcherLimits = { pollMs: 30_000, listMs: 10 * 60_000, activeMs: 24 * 60 * 60_000, maxBytes: 4 * 1024 * 1024 };

const keyOf = (session: Pick<WatchedSession, 'providerId' | 'nativeSessionId'>) => `${session.providerId}:${session.nativeSessionId}`;

export interface TranscriptWatcher {
  start(): void;
  /** The connection came back: the Relay is told the reach again. */
  reconnected(): void;
  stop(): void;
  /** One pass now (tests and a page that asks); resolves when it ends. */
  pass(): Promise<void>;
}

export function createTranscriptWatcher(ports: TranscriptWatcherPorts, overrides: Partial<TranscriptWatcherLimits> = {}): TranscriptWatcher {
  const limits = { ...TRANSCRIPT_WATCHER_LIMITS, ...overrides };
  let timer: unknown;
  let started = false;
  let stopped = false;
  let running: Promise<void> | undefined;
  /** The update time each session had when this process last followed it to its end. */
  const followedAt = new Map<string, number>();
  let listedAt = Number.NEGATIVE_INFINITY;
  let known: readonly WatchedSession[] = [];

  const coveredSince = (): number => {
    const at = ports.ledger.coveredSince();
    if (at !== undefined) return at;
    const now = ports.now();
    ports.ledger.setCoveredSince(now);
    return now;
  };

  async function followOne(session: WatchedSession, since: number): Promise<void> {
    const key = keyOf(session);
    const saved = ports.ledger.cursor(key);
    const savedCursor = saved.state === 'saved' ? saved.cursor : undefined;
    if (ports.published(key)) {
      // The runtime's publication appends what it writes: start after it.
      const end = await ports.follow(session, { maxBytes: limits.maxBytes });
      if (end.cursor !== savedCursor) ports.ledger.setCursor(key, end.cursor);
      return;
    }
    let cursor = savedCursor;
    // A session never followed starts at the end (or its start, when it is newer than the watcher); a lost cursor is read again from
    // the start, never from the end, so nothing is skipped.
    let fromStart = saved.state === 'lost' || saved.state === 'none' && session.createdAt >= since;
    for (;;) {
      const read = await ports.follow(session, { ...(cursor !== undefined ? { cursor } : fromStart ? { fromStart: true as const } : {}), maxBytes: limits.maxBytes });
      fromStart = false;
      if (read.observations.length > 0) await ports.append(session, read.observations);
      if (read.cursor !== cursor) ports.ledger.setCursor(key, read.cursor);
      cursor = read.cursor;
      if (!read.more || stopped) return;
    }
  }

  async function runPass(): Promise<void> {
    if (!ports.granted()) return;
    const since = coveredSince();
    if (ports.now() - listedAt >= limits.listMs) { known = await ports.sessions(); listedAt = ports.now(); }
    for (const session of known) {
      if (stopped) return;
      const key = keyOf(session);
      if (followedAt.get(key) === session.updatedAt && ports.now() - session.updatedAt >= limits.activeMs) continue;
      // A session that cannot be followed now (unreadable, an append refused) is tried again at the next pass from the same cursor.
      try { await followOne(session, since); followedAt.set(key, session.updatedAt); } catch { /* The next pass tries again. */ }
    }
  }

  const later = () => {
    if (!started || stopped) return;
    timer = ports.schedule(() => { timer = undefined; void pass().finally(later); }, limits.pollMs);
  };

  function pass(): Promise<void> {
    running ??= runPass().catch(() => undefined).finally(() => { running = undefined; });
    return running;
  }

  return {
    start() {
      if (started || stopped) return;
      started = true;
      ports.reportReach(coveredSince());
      void pass().finally(later);
    },
    reconnected() { if (started && !stopped) ports.reportReach(coveredSince()); },
    stop() {
      stopped = true;
      if (timer !== undefined) ports.cancel(timer);
      timer = undefined;
    },
    pass,
  };
}

/** How the ledger writes a file: the whole new content or nothing (a temporary file, synced, then renamed over the old one). */
export interface LedgerFiles {
  read(path: string): string | undefined;
  writeAtomic(path: string, text: string): void;
  rename(from: string, to: string): void;
}

/**
 * The ledger in a directory of the Controller's state: the time the watcher began in one file and each session's cursor in files of
 * its own, read when the session is followed and written when its cursor moves. Nothing is held in memory per session.
 * - A cursor file holds the cursor and its digest, written atomically; before a new cursor is written the current one is kept as the
 *   session's previous cursor, so a crash at any point leaves the new cursor, or the previous one (whose items the extend takes again
 *   without adding them twice), or both.
 * - A file that is empty, cut short or does not match its digest is not a cursor: the previous one is read instead, and when neither
 *   can be read the session's cursor is `lost`.
 */
export function fileWatcherLedger(directory: string, files: LedgerFiles): WatcherLedger {
  const sincePath = `${directory}/covered-since.json`;
  const base = (key: string) => `${directory}/${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
  const digest = (cursor: string) => createHash('sha256').update(cursor).digest('hex');
  const readCursor = (path: string): string | 'missing' | 'invalid' => {
    let text: string | undefined;
    try { text = files.read(path); } catch { return 'invalid'; }
    if (text === undefined) return 'missing';
    try {
      const stored = JSON.parse(text) as { cursor?: unknown; digest?: unknown };
      return typeof stored.cursor === 'string' && stored.digest === digest(stored.cursor) ? stored.cursor : 'invalid';
    } catch { return 'invalid'; }
  };
  let since: number | undefined;
  try {
    const stored = JSON.parse(files.read(sincePath) ?? 'null') as unknown;
    if (typeof stored === 'number') since = stored;
  } catch { /* A ledger that cannot be read starts again: sessions are followed from their current end. */ }
  return {
    coveredSince: () => since,
    setCoveredSince(at) { since = at; try { files.writeAtomic(sincePath, JSON.stringify(at)); } catch { /* Kept in memory; written again at the next start. */ } },
    cursor(key) {
      const current = readCursor(`${base(key)}.cursor`);
      if (current !== 'missing' && current !== 'invalid') return { state: 'saved', cursor: current };
      const previous = readCursor(`${base(key)}.previous`);
      if (previous !== 'missing' && previous !== 'invalid') return { state: 'saved', cursor: previous };
      return current === 'missing' && previous === 'missing' ? { state: 'none' } : { state: 'lost' };
    },
    setCursor(key, cursor) {
      const path = `${base(key)}.cursor`;
      try {
        if (readCursor(path) !== 'missing' && readCursor(path) !== 'invalid') files.rename(path, `${base(key)}.previous`);
        files.writeAtomic(path, JSON.stringify({ cursor, digest: digest(cursor) }));
      } catch { /* The next follow starts from the cursor written before, whose items the extend takes again without adding them twice. */ }
    },
  };
}
