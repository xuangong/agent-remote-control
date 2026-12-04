import type { PendingWaitRecord } from '@orchardworks/agent-remote-protocol';
import type { WaitObserver } from '@orchardworks/agent-provider-sdk';
import { currentRequest } from './request-scope.js';

/**
 * Pending waits: every await that can wait long registers what it waits for, with the session's digest and the time it started, and unregisters when
 * it settles. A hang then names the waits that are still pending.
 *
 * Contract.
 * - P1 `observe` is a `WaitObserver`: the wait settles as it did, and is listed from the call until it settles.
 * - P2 A wait remembers the request it was started in, so `snapshot` can list a request's waits; a wait of the same session without a request (a release
 *   the idle sweep started) is listed with them.
 * - P3 A wait past its `deadlineMs` is `overdue`; the registry cancels nothing.
 * - P6 An `abandonable` wait still pending `ABANDON_GRACE_MS` after its deadline is unlisted and fails with `WaitAbandonedError`, so a stuck close or
 *   resume never keeps a waiter, or an entry, past deadline plus grace. The work underneath is detached, not cancelled; its late outcome is dropped.
 * - P4 At most 512 waits are listed; more are still awaited, unlisted.
 * - P5 A wait carries a label and a digest, never the text the wait is about.
 *
 * Ports: the clock; the global timers.
 */
interface Entry { label: string; ref?: string; requestId?: string; startedAt: number; deadlineMs?: number }
export const MAX_PENDING_WAITS = 512;
export const ABANDON_GRACE_MS = 5000;
export class WaitAbandonedError extends Error {
  readonly code = 'wait_abandoned';
  constructor(readonly label: string) { super(`The wait for ${label} did not finish within its deadline and was given up.`); }
}

export interface WaitRegistry {
  readonly observe: WaitObserver;
  snapshot(target?: { requestId?: string; sessionRef?: string }): PendingWaitRecord[];
  size(): number;
}

export function createWaitRegistry(now: () => number): WaitRegistry {
  const entries = new Set<Entry>();
  const observe: WaitObserver = (label, wait, options) => {
    if (entries.size >= MAX_PENDING_WAITS) return wait;
    const entry: Entry = { label, startedAt: now(), ...(options.ref ? { ref: options.ref } : {}), ...(options.deadlineMs === undefined ? {} : { deadlineMs: options.deadlineMs }),
      ...(currentRequest() ? { requestId: currentRequest()!.requestId } : {}) };
    entries.add(entry);
    if (!options.abandonable || options.deadlineMs === undefined) {
      const done = () => { entries.delete(entry); };
      wait.then(done, done);
      return wait;
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { entries.delete(entry); reject(new WaitAbandonedError(label)); }, options.deadlineMs! + ABANDON_GRACE_MS);
      timer.unref?.();
      wait.then(value => { clearTimeout(timer); entries.delete(entry); resolve(value); }, error => { clearTimeout(timer); entries.delete(entry); reject(error); });
    });
  };
  return {
    observe,
    size: () => entries.size,
    snapshot(target) {
      const at = now();
      return [...entries]
        .filter(entry => !target || (target.requestId !== undefined && entry.requestId === target.requestId) || (target.sessionRef !== undefined && entry.ref === target.sessionRef))
        .sort((a, b) => a.startedAt - b.startedAt).slice(0, 20)
        .map(entry => { const ageMs = Math.max(0, at - entry.startedAt); return { label: entry.label, ...(entry.ref ? { sessionRef: entry.ref } : {}),
          startedAtMs: entry.startedAt, ageMs, ...(entry.deadlineMs === undefined ? {} : { deadlineMs: entry.deadlineMs }),
          ...(entry.deadlineMs !== undefined && ageMs > entry.deadlineMs ? { overdue: true as const } : {}) }; });
    },
  };
}
