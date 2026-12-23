/**
 * Which of a conversation's children (subagents, sub-sessions) a list shows by default: those that need the person, those at work
 * and those that ended within the last half hour, the most recent activity first. Older ended children wait behind "Earlier N",
 * searchable by title. One rule for the timeline fold, the sidebar nest under a bot and the details list.
 */

/** A child as the rule reads it. `idle` holds its context but works on nothing; it counts as ended for showing. */
export type ChildListState = 'verifying_usage' | 'needs_you' | 'working' | 'idle' | 'ended';
export interface ChildListFacts { state: ChildListState; /** Its last activity, in milliseconds since the epoch, when known. */ activityAt?: number; title: string }

/** An ended child stays in the default list this long after its last activity. */
export const CHILD_RECENT_MS = 30 * 60_000;

export interface ChildListSplit<T> {
  /** Needs you, working and recently ended, the most recent activity first. */
  shown: T[];
  /** The other ended children, the most recent activity first. */
  earlier: T[];
  /** What the shown ones are doing, for the heading's count. */
  counts: { verifyingUsage: number; needsYou: number; working: number; recent: number };
}

/** A native child session as the rule reads it: its status, and its last activity (`updatedAt`, else when it was created). */
export function nativeChildFacts(child: { title: string; status?: 'starting' | 'idle' | 'running' | 'waiting' | 'failed' | 'closed'; updatedAt?: string; createdAt?: string }): ChildListFacts {
  const at = Date.parse(child.updatedAt ?? child.createdAt ?? '');
  return { title: child.title, state: child.status === 'waiting' ? 'needs_you' : child.status === 'running' || child.status === 'starting' ? 'working' : child.status === 'idle' ? 'idle' : 'ended',
    ...(Number.isFinite(at) ? { activityAt: at } : {}) };
}

/** Splits children into the default list and the earlier ones. `keep` names a child that stays shown, such as the one on screen. */
export function splitChildList<T>(items: readonly T[], facts: (item: T) => ChildListFacts, now: number, keep?: (item: T) => boolean): ChildListSplit<T> {
  const read = items.map((item, index) => ({ item, index, facts: facts(item) }));
  read.sort((a, b) => (b.facts.activityAt ?? -Infinity) - (a.facts.activityAt ?? -Infinity) || a.index - b.index);
  const shown: T[] = [], earlier: T[] = [], counts = { verifyingUsage: 0, needsYou: 0, working: 0, recent: 0 };
  for (const { item, facts: { state, activityAt } } of read) {
    const active = state === 'verifying_usage' || state === 'needs_you' || state === 'working';
    const recent = !active && activityAt !== undefined && now - activityAt < CHILD_RECENT_MS;
    if (!active && !recent && !keep?.(item)) { earlier.push(item); continue; }
    shown.push(item);
    if (state === 'verifying_usage') counts.verifyingUsage++; else if (state === 'needs_you') counts.needsYou++; else if (state === 'working') counts.working++; else counts.recent++;
  }
  return { shown, earlier, counts };
}

/** The children whose title holds every word of the query, case and width aside; an empty query keeps all. */
export function searchChildList<T>(items: readonly T[], title: (item: T) => string, query: string): T[] {
  const words = query.normalize('NFKC').toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...items];
  return items.filter(item => { const text = title(item).normalize('NFKC').toLocaleLowerCase(); return words.every(word => text.includes(word)); });
}
