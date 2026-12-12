import type { BackfillStep } from './journal-publication.js';

/**
 * The history backfill (history-backfill.md): publishes each native session's older history into its journal in the
 * background, so search reaches every chat and any session opens from the journal.
 *
 * Contract.
 * - Order (C2): sessions by their last activity, newest first, so the oldest come last; within a session, newest history first.
 * - When (C3): only while the Host is idle, no turn running and none for `idleMs`; a turn that starts pauses the backfill
 *   before its next page.
 * - Throttle (C4): one session at a time, one step every `stepIntervalMs` at least, and no more than `bytesPerMinute`.
 * - Resumable (C5): the journal is the record of progress (its acknowledgement names its oldest item); the ledger only
 *   remembers the sessions that are finished or capped, so a restart does not read them again.
 * - Reach (C11): after each step the Relay is told the time back to which every session is in the journal, null when done.
 *
 * Ports: candidates (the sessions of providers that read history without a runtime), the publisher's backfill calls,
 * `openHistory` (follows a session that no runtime publishes, read from its native history), whether the Host is busy,
 * the ledger, a clock and a scheduler. It keeps the queue and the reach in memory.
 */
export interface BackfillCandidate { providerId: string; nativeSessionId: string; updatedAt: number }

export interface BackfillLedger {
  /** The finished sessions: `capped` holds the time of the oldest item the journal took before its cap refused more. */
  finished(): ReadonlyMap<string, { capped?: number }>;
  finish(sessionKey: string, capped?: number): void;
}

export interface HistoryBackfillPorts {
  candidates(): Promise<readonly BackfillCandidate[]>;
  /** Whether a turn runs in any session of the Host. */
  hostBusy(): boolean;
  granted(): boolean;
  publisherOf(sessionKey: string): string | undefined;
  backfillStep(sessionKey: string, limit: number, pages: number): Promise<BackfillStep>;
  reportBackfill(reach: number | null): boolean;
  /** Follows a session no runtime publishes, read from its native history; `close` stops following it. */
  openHistory(candidate: BackfillCandidate): Promise<{ close(): Promise<void> }>;
  ledger: BackfillLedger;
  now(): number;
  schedule(callback: () => void, delayMs: number): unknown;
  cancel(timer: unknown): void;
}

export interface HistoryBackfillLimits {
  idleMs: number;
  stepIntervalMs: number;
  bytesPerMinute: number;
  /** Items one step prepends at most. */
  stepItems: number;
  /** Native pages one step reads at most while it looks for items older than the journal's oldest. */
  stepPages: number;
  /** How long a session waits for its journal to go live before the backfill moves on. */
  openWaitMs: number;
  /** How often the backfill looks again when it is waiting (busy Host, no connection). */
  pollMs: number;
  /** How long after finishing every session the backfill lists the sessions again. */
  rescanMs: number;
}

export const HISTORY_BACKFILL_LIMITS: HistoryBackfillLimits = {
  idleMs: 30_000, stepIntervalMs: 2_000, bytesPerMinute: 4 * 1024 * 1024, stepItems: 200, stepPages: 5, openWaitMs: 30_000, pollMs: 10_000, rescanMs: 10 * 60_000,
};

const keyOf = (candidate: Pick<BackfillCandidate, 'providerId' | 'nativeSessionId'>) => `${candidate.providerId}:${candidate.nativeSessionId}`;

export interface HistoryBackfill {
  /** Starts the loop; a started backfill keeps running until `stop`. */
  start(): void;
  /** A turn started or ended somewhere on the Host: the idle clock restarts. */
  activity(): void;
  /** The connection came back: the Relay is told the reach again. */
  reconnected(): void;
  stop(): Promise<void>;
  /** The reach last computed (null: done; undefined: not known yet). */
  reach(): number | null | undefined;
}

export function createHistoryBackfill(ports: HistoryBackfillPorts, overrides: Partial<HistoryBackfillLimits> = {}): HistoryBackfill {
  const limits = { ...HISTORY_BACKFILL_LIMITS, ...overrides };
  let timer: unknown;
  let stopped = true;
  let lastActivity = ports.now();
  let queue: BackfillCandidate[] | undefined;
  let current: { candidate: BackfillCandidate; opened?: { close(): Promise<void> }; since: number; oldestAt?: number } | undefined;
  let reached: number | null | undefined;
  /** Bytes published per step in the last minute, for the rate. */
  const sent: Array<{ at: number; bytes: number }> = [];

  const later = (delayMs: number) => {
    if (stopped) return;
    if (timer !== undefined) ports.cancel(timer);
    timer = ports.schedule(() => { timer = undefined; void tick(); }, delayMs);
  };

  /** The time back to which every session is in the journal (C11). */
  const computeReach = (): number | null => {
    const finished = ports.ledger.finished();
    let reach: number | null = null;
    const raise = (at: number | undefined) => { if (at !== undefined && (reach === null || at > reach)) reach = at; };
    for (const entry of finished.values()) raise(entry.capped);
    if (current) raise(current.oldestAt ?? current.candidate.updatedAt);
    const next = queue?.find(candidate => candidate !== current?.candidate);
    if (next) raise(next.updatedAt);
    return reach;
  };

  const report = () => {
    reached = computeReach();
    ports.reportBackfill(reached);
  };

  const finishCurrent = async (capped?: number) => {
    const done = current;
    if (!done) return;
    current = undefined;
    ports.ledger.finish(keyOf(done.candidate), capped);
    queue = queue?.filter(candidate => candidate !== done.candidate);
    await done.opened?.close().catch(() => undefined);
  };

  const waitForRate = (): number => {
    const now = ports.now();
    while (sent.length > 0 && now - sent[0]!.at >= 60_000) sent.shift();
    const bytes = sent.reduce((sum, entry) => sum + entry.bytes, 0);
    return bytes < limits.bytesPerMinute ? 0 : sent[0]!.at + 60_000 - now;
  };

  async function tick(): Promise<void> {
    if (stopped) return;
    try {
      if (!ports.granted()) { later(limits.pollMs); return; }
      // A turn seen running restarts the quiet period, so the backfill also pauses for turns nobody announced.
      if (ports.hostBusy()) { lastActivity = ports.now(); later(limits.pollMs); return; }
      const quiet = ports.now() - lastActivity;
      if (quiet < limits.idleMs) { later(limits.idleMs - quiet); return; }
      const rateWait = waitForRate();
      if (rateWait > 0) { later(rateWait); return; }
      if (!queue) {
        const finished = ports.ledger.finished();
        queue = [...await ports.candidates()].filter(candidate => !finished.has(keyOf(candidate)))
          .sort((left, right) => right.updatedAt - left.updatedAt || (keyOf(left) < keyOf(right) ? -1 : 1));
      }
      if (!current) {
        const next = queue[0];
        // Every session is in: look again later for sessions written meanwhile outside the Controller (a terminal, another tool).
        if (!next) { report(); queue = undefined; later(limits.rescanMs); return; }
        current = { candidate: next, since: ports.now() };
        if (!ports.publisherOf(keyOf(next))) current.opened = await ports.openHistory(next);
      }
      const step = await ports.backfillStep(keyOf(current.candidate), limits.stepItems, limits.stepPages);
      if (step.status === 'not_live') {
        // A journal that does not go live in time (refused, or the session went away) is left for the next run of the backfill.
        if (ports.now() - current.since > limits.openWaitMs) {
          const skipped = current;
          current = undefined;
          queue = queue.filter(candidate => candidate !== skipped.candidate);
          await skipped.opened?.close().catch(() => undefined);
        }
        later(limits.pollMs / 10);
        return;
      }
      sent.push({ at: ports.now(), bytes: step.bytes });
      if (step.oldestAt !== undefined) current.oldestAt = step.oldestAt;
      if (step.status === 'done') await finishCurrent();
      else if (step.status === 'capped') await finishCurrent(current.oldestAt ?? current.candidate.updatedAt);
      report();
      later(limits.stepIntervalMs);
    } catch {
      later(limits.pollMs);
    }
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      later(0);
    },
    activity() { lastActivity = ports.now(); },
    reconnected() {
      if (reached !== undefined) ports.reportBackfill(reached);
      later(0);
    },
    async stop() {
      stopped = true;
      if (timer !== undefined) ports.cancel(timer);
      timer = undefined;
      const open = current?.opened;
      current = undefined;
      await open?.close().catch(() => undefined);
    },
    reach: () => reached,
  };
}

/** The ledger in a JSON file of the Controller's state directory, written whole on each change. */
export function fileBackfillLedger(path: string, files: { read(path: string): string | undefined; write(path: string, text: string): void }): BackfillLedger {
  const entries = new Map<string, { capped?: number }>();
  try {
    const stored = JSON.parse(files.read(path) ?? '{}') as { finished?: Record<string, { capped?: number }> };
    for (const [key, value] of Object.entries(stored.finished ?? {})) entries.set(key, typeof value?.capped === 'number' ? { capped: value.capped } : {});
  } catch { /* A ledger that cannot be read starts empty: the journal still holds what was published. */ }
  return {
    finished: () => entries,
    finish(sessionKey, capped) {
      entries.set(sessionKey, capped === undefined ? {} : { capped });
      try { files.write(path, JSON.stringify({ finished: Object.fromEntries(entries) })); } catch { /* The next finish writes it again. */ }
    },
  };
}
