/**
 * Native process registry: every native process this Controller started and still owns, from its spawn (or the attach that started it) to its exit,
 * and how many runtimes it released, by reason.
 *
 * Contract.
 * - N1 An entry is `{ pid, kind, purpose, providerId?, nativeSessionId?, startedAt, marker? }`; a pid appears once. `register` adds or replaces an
 *   entry; `unregister` removes it.
 * - N2 `syncSessions` replaces every `session` and `one_shot` entry with the runtimes the providers record now, keeping the `startedAt` of a pid
 *   that was already known; `server` and `helper` entries are left alone.
 * - N3 `counts` gives the entries by kind, every kind present (0 when none).
 * - N4 `countRelease` adds to the count of one reason; `releases` gives every reason (0 when none). Counts only grow while the Controller runs.
 *
 * Ports: none. Mutable state: the entries and the counts.
 */
export const NATIVE_PROCESS_KINDS = ['session', 'one_shot', 'server', 'helper'] as const;
export type NativeProcessKind = typeof NATIVE_PROCESS_KINDS[number];
export const RELEASE_REASONS = ['idle', 'budget', 'pressure', 'one_shot', 'reconciled', 'restart'] as const;
export type ReleaseReason = typeof RELEASE_REASONS[number];

export interface NativeProcessEntry {
  pid: number;
  kind: NativeProcessKind;
  /** What it is for, in a few words: the provider's session CLI, a work triage, the OpenCode server. */
  purpose: string;
  providerId?: string;
  nativeSessionId?: string;
  startedAt: number;
  /** The launch marker it was spawned with, when it carries one. */
  marker?: string;
}

export function createNativeProcessRegistry() {
  const entries = new Map<number, NativeProcessEntry>();
  const released = new Map<ReleaseReason, number>();
  return {
    register(entry: NativeProcessEntry): void { if (Number.isSafeInteger(entry.pid) && entry.pid > 0) entries.set(entry.pid, { ...entry }); },
    unregister(pid: number): void { entries.delete(pid); },
    has(pid: number): boolean { return entries.has(pid); },
    syncSessions(current: ReadonlyArray<Omit<NativeProcessEntry, 'kind'> & { kind: 'session' | 'one_shot' }>): void {
      const previous = new Map([...entries.values()].filter(entry => entry.kind === 'session' || entry.kind === 'one_shot').map(entry => [entry.pid, entry] as const));
      for (const pid of previous.keys()) entries.delete(pid);
      for (const entry of current) {
        if (!Number.isSafeInteger(entry.pid) || entry.pid < 1 || entries.has(entry.pid)) continue;
        entries.set(entry.pid, { ...entry, startedAt: previous.get(entry.pid)?.startedAt ?? entry.startedAt });
      }
    },
    list(): NativeProcessEntry[] { return [...entries.values()].map(entry => ({ ...entry })).sort((a, b) => a.startedAt - b.startedAt || a.pid - b.pid); },
    counts(): Record<NativeProcessKind, number> {
      const counts = Object.fromEntries(NATIVE_PROCESS_KINDS.map(kind => [kind, 0])) as Record<NativeProcessKind, number>;
      for (const entry of entries.values()) counts[entry.kind] += 1;
      return counts;
    },
    countRelease(reason: ReleaseReason, count = 1): void { if (count > 0) released.set(reason, (released.get(reason) ?? 0) + count); },
    releases(): Record<ReleaseReason, number> { return Object.fromEntries(RELEASE_REASONS.map(reason => [reason, released.get(reason) ?? 0])) as Record<ReleaseReason, number>; },
  };
}
export type NativeProcessRegistry = ReturnType<typeof createNativeProcessRegistry>;
