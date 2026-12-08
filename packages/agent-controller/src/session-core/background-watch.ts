/**
 * What happens after a sub-session's turn ends while background work it started still runs (coordination gaps design 5). The agent normally wakes the
 * session itself when that work ends, and that turn reports the result. This watch is the backstop: once the agent counts no background work and the
 * session has started no turn for `nudgeMs`, it says `quiet` (the sub-session is told to deliver its result); after `maxMs` with work still running it
 * says `expired`. A turn that starts stops it. It reads the agent's count every `pollMs`; a count it cannot read is taken as work still running.
 */
import { SUB_BACKGROUND_MAX_MS, SUB_BACKGROUND_NUDGE_MS } from '@orchardworks/agent-remote-protocol';

export interface BackgroundWatchPorts {
  /** How much background work the agent counts now; undefined when it cannot say. */
  pending(): Promise<number | undefined>;
  ended(kind: 'quiet' | 'expired'): void;
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}
export interface BackgroundWatch { stop(): void }
export const BACKGROUND_POLL_MS = 15_000;

export function watchBackground(ports: BackgroundWatchPorts, options: { pollMs?: number; nudgeMs?: number; maxMs?: number } = {}): BackgroundWatch {
  const pollMs = options.pollMs ?? BACKGROUND_POLL_MS, nudgeMs = options.nudgeMs ?? SUB_BACKGROUND_NUDGE_MS, maxMs = options.maxMs ?? SUB_BACKGROUND_MAX_MS;
  const since = ports.now();
  let quietSince: number | undefined, handle: unknown, stopped = false;
  const finish = (kind: 'quiet' | 'expired') => { stopped = true; ports.ended(kind); };
  const check = async () => {
    if (stopped) return;
    const pending = await ports.pending().catch(() => undefined);
    if (stopped) return;
    const now = ports.now();
    if (pending === 0) { quietSince ??= now; if (now - quietSince >= nudgeMs) return finish('quiet'); }
    else quietSince = undefined;
    if (now - since >= maxMs) return finish('expired');
    handle = ports.setTimeout(() => { void check(); }, pollMs);
  };
  handle = ports.setTimeout(() => { void check(); }, pollMs);
  return { stop() { stopped = true; if (handle !== undefined) ports.clearTimeout(handle); } };
}
