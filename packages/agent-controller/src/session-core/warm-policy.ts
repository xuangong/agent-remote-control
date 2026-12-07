/**
 * Warm policy: which of the sessions the Relay ranked this Controller keeps resident ahead of the person, which of them to start now, and which
 * to let go. Pure: the facts and the time are the caller's.
 *
 * Contract.
 * - W1 `ranked` is the Relay's keep-warm order, best first. The first `limit` members that are not `unavailable` (retry not due, or capped) and not
 *   `shed` are admitted; `limit` 0 admits none, which turns warming off.
 * - W2 A start is an admitted member that is neither resident nor starting, in rank order, at most `concurrency` at a time counting those already
 *   starting. Nothing starts under pressure or while cooling down.
 * - W3 Pressure is free memory under `WARM_FREE_MEMORY_MIN` (15%) or an overloaded Host; an unknown free memory is room. Under pressure the one
 *   lowest-priority resident member that is not busy is evicted, so a recovering Host is not emptied at once, and it is not admitted again until
 *   the caller stops shedding it.
 * - W4 A resident member past the limit that is not busy is evicted too. A busy member (a running turn or a pending interaction) is never evicted.
 * - W6 While the Host's resident budget holds (`hold`: memory pressure, or the cap reached with no cold runtime left to give way,
 *   `resident-budget.ts` B5), nothing starts and the members shed stay shed; the budget itself chooses what gives way.
 * - W5 A failed or lost resume is retried after `retryAfterMs(failures)`, which doubles from 5 s to 10 minutes; `WARM_FAILURE_CAP` failures stop it.
 */
export const WARM_FREE_MEMORY_MIN = 0.15;
export const WARM_FAILURE_CAP = 5;
export const WARM_CONCURRENCY = 2;
export const WARM_DEFAULT_LIMIT = 8;

export interface WarmPressure { freeShare?: number; overloaded: boolean; hold?: boolean }
export interface WarmFacts {
  ranked: readonly string[];
  limit: number;
  resident: ReadonlySet<string>;
  starting: ReadonlySet<string>;
  /** A turn runs, or an interaction waits for the person. */
  busy: ReadonlySet<string>;
  /** Not to be started now: its retry is not due, or it failed `WARM_FAILURE_CAP` times. */
  unavailable: ReadonlySet<string>;
  /** Released under pressure and not yet allowed back. */
  shed: ReadonlySet<string>;
  pressure: WarmPressure;
  concurrency: number;
  coolingDown: boolean;
}
export interface WarmPlan { admitted: string[]; start: string[]; evict: string[] }

export const underPressure = (pressure: WarmPressure): boolean => pressure.overloaded || (pressure.freeShare !== undefined && pressure.freeShare < WARM_FREE_MEMORY_MIN);

export function planWarm(facts: WarmFacts): WarmPlan {
  if (facts.limit <= 0) return { admitted: [], start: [], evict: [] };
  const eligible = facts.ranked.filter(key => !facts.unavailable.has(key) && !facts.shed.has(key));
  let admitted = eligible.slice(0, facts.limit);
  const evictable = (key: string) => facts.resident.has(key) && !facts.busy.has(key);
  const evict = [...facts.ranked].reverse().filter(key => !admitted.includes(key) && evictable(key));
  if (underPressure(facts.pressure)) {
    const lowest = [...facts.ranked].reverse().find(key => admitted.includes(key) && evictable(key));
    if (lowest !== undefined) { evict.push(lowest); admitted = admitted.filter(key => key !== lowest); }
    return { admitted, start: [], evict };
  }
  if (facts.coolingDown || facts.pressure.hold) return { admitted, start: [], evict };
  const slots = Math.max(0, facts.concurrency - facts.starting.size);
  const start = admitted.filter(key => !facts.resident.has(key) && !facts.starting.has(key)).slice(0, slots);
  return { admitted, start, evict };
}

export const retryAfterMs = (failures: number): number => Math.min(600_000, 5_000 * 2 ** Math.max(0, failures - 1));
