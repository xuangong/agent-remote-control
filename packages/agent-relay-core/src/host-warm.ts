/**
 * Host warm: what the Relay tells each Controller that takes the keep-warm set, and when. The set rides on `journal_shown` (`remote-host-journal.ts`).
 *
 * Contract.
 * - H1 `message` is the Host's complete shown set with its ranked warm members (`warm-set.ts`, from `warm-facts.ts`) and its limit: the owner's choice for the Host, else
 *   `WARM_DEFAULT_LIMIT`, 0 when warming is off. It is built only for a Controller that asked (`journalWarm=1`).
 * - H2 `unchanged` is true when the message equals the last one sent to the Host's current connection, so a state report that changes nothing sends nothing; `sent` records one.
 * - H3 A page that stops showing a session leaves its last time shown behind, which counts as activity (`warm-facts.ts`).
 * - H4 `schedule` runs `refresh` for a Host a short while after its states change, and every `WARM_REFRESH_MS` while it is connected, so a routine coming due and activity ageing out
 *   are seen without any event.
 *
 * Ports: the broker's state, the roster, the clock and the scheduler. It keeps no state that the Relay cannot rebuild: the times a page last showed a session, in memory.
 */
import type { JournalWarm, WindowGroup } from '@orchardworks/agent-remote-protocol';
import { accountDirectory } from './assistants.js';
import type { Binding, Host } from './broker-types.js';
import type { SavedTeam } from './team-delivery.js';
import { collectWarmCandidates } from './warm-facts.js';
import { rankWarmSet, WARM_DEFAULT_LIMIT } from './warm-set.js';
import type { BrokerScheduler } from './transport.js';

export const WARM_REFRESH_MS = 60_000;
export const WARM_STATES_DEBOUNCE_MS = 1_000;

export interface HostWarmPorts {
  state: { readonly bindings: ReadonlyMap<string, Binding>; readonly teams: readonly SavedTeam[] };
  groups?(): readonly WindowGroup[];
  ownerSubject?: string;
  now(): number;
  scheduler: BrokerScheduler;
  /** The session keys pages show for the Host now. */
  shown(hostId: string): string[];
  /** Sends the Host its set again if it changed. */
  refresh(host: Host): void;
}

export function createHostWarm(ports: HostWarmPorts) {
  const lastShownAt = new Map<string, Map<string, number>>();
  const previousShown = new Map<string, Set<string>>();
  const lastSent = new WeakMap<Host, string>();
  const pending = new WeakMap<Host, unknown>();
  const loops = new WeakMap<Host, unknown>();

  function noteShown(hostId: string, keys: readonly string[]): void {
    const now = ports.now(), before = previousShown.get(hostId) ?? new Set<string>(), after = new Set(keys);
    const times = lastShownAt.get(hostId) ?? new Map<string, number>();
    for (const key of before) if (!after.has(key)) times.set(key, now);
    lastShownAt.set(hostId, times); previousShown.set(hostId, after);
  }
  function limitOf(host: Host): number { return host.warmLimit ?? WARM_DEFAULT_LIMIT; }

  function message(host: Host, shown: readonly string[]): JournalWarm {
    const limit = limitOf(host);
    if (limit === 0) return { members: [], limit: 0 };
    const candidates = collectWarmCandidates({
      hostId: host.id, ...(ports.ownerSubject === undefined ? {} : { ownerSubject: ports.ownerSubject }), bindings: ports.state.bindings.values(),
      states: [...host.sessionStates?.states.values() ?? []], bots: ports.groups ? accountDirectory(ports.groups()).filter(item => item.key.startsWith('b_')).map(item => ({ key: item.key, hostId: item.hostId, providerId: item.providerId, nativeSessionId: item.nativeSessionId, ...(item.primary ? { primary: true as const } : {}) })) : [],
      teams: ports.state.teams, shown: new Set(shown), lastShownAt: lastShownAt.get(host.id) ?? new Map(),
    });
    return { members: rankWarmSet(candidates, { now: ports.now() }).map(({ sessionKey, agentId }) => ({ sessionKey, agentId })), limit };
  }
  const unchanged = (host: Host, payload: unknown): boolean => lastSent.get(host) === JSON.stringify(payload);
  const sent = (host: Host, payload: unknown): void => { lastSent.set(host, JSON.stringify(payload)); };

  /** Starts the Host's periodic refresh once per connection, and a refresh soon after its states change. */
  function schedule(host: Host, soon = false): void {
    if (!host.journalWarm) return;
    if (soon) {
      if (pending.has(host)) return;
      pending.set(host, ports.scheduler.setTimeout(() => { pending.delete(host); ports.refresh(host); }, WARM_STATES_DEBOUNCE_MS));
    }
    if (loops.has(host)) return;
    const tick = () => {
      if (!host.journalWarm || !host.ready) { loops.delete(host); return; }
      ports.refresh(host);
      loops.set(host, ports.scheduler.setTimeout(tick, WARM_REFRESH_MS));
    };
    loops.set(host, ports.scheduler.setTimeout(tick, WARM_REFRESH_MS));
  }
  return { message, unchanged, sent, noteShown, schedule, limitOf };
}
export type HostWarm = ReturnType<typeof createHostWarm>;
