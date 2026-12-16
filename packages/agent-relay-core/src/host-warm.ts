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
 * - H5 The time of a session's journal head is read from the Relay's own store in the background, once per `WARM_HEAD_STALE_MS`, and counts as activity (`warm-facts.ts`); a read that learns something sends the set again.
 *
 * - H6 The owner's commands for a bot's main session (`command`): `prepare` and `retry` put the session first in the Host's set for `WARM_FORCED_MS` at once, `release` takes it out of the set until it is
 *   used again: it becomes busy (a send starts a turn), or a page starts showing it (a page that already showed it when it was released does not count, so the open page does not
 *   warm it again at once; leaving it and opening it again does); each is also sent once, with a unique id, on the next message to a Controller that asked for commands (`presenceActions=1`), and never to one that did not.
 *
 * - H7 The owner's resident cap for the Host (`residentCap`) rides on every message to a Controller that asked for it (`residentBudget=1`), and never on one to a Controller that did not.
 *
 * Ports: the broker's state, the roster, the clock and the scheduler. It keeps no state that the Relay cannot rebuild: the times a page last showed a session, in memory.
 */
import { JOURNAL_WARM_MAX_SESSIONS, type JournalWarm, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { accountDirectory } from './assistants.js';
import type { Binding, Host } from './broker-types.js';
import type { SavedTeam } from './team-delivery.js';
import { collectWarmCandidates } from './warm-facts.js';
import { rankWarmSet, WARM_DEFAULT_LIMIT } from './warm-set.js';
import type { BrokerScheduler } from './transport.js';

export const WARM_REFRESH_MS = 60_000;
export const WARM_STATES_DEBOUNCE_MS = 1_000;
/** How long a prepared session stays first in its Host's set. */
export const WARM_FORCED_MS = 30 * 60_000;

export interface WarmCommand { action: 'prepare' | 'retry' | 'release'; sessionKey: string; agentId: string }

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
  /** The time of a session's journal head, from the Relay's own store; undefined when it has none. */
  headActivity?(hostId: string, sessionKey: string): Promise<number | undefined>;
}

/** How long a journal head's time is trusted before it is read again. */
export const WARM_HEAD_STALE_MS = 5 * 60_000;

export function createHostWarm(ports: HostWarmPorts) {
  const lastShownAt = new Map<string, Map<string, number>>();
  const previousShown = new Map<string, Set<string>>();
  const lastSent = new WeakMap<Host, string>();
  const pending = new WeakMap<Host, unknown>();
  const loops = new WeakMap<Host, unknown>();
  /** The time of each session's journal head, read from the store in the background (the Relay keeps it across restarts; the states a Controller reports exist only while a page listens). */
  const heads = new Map<string, Map<string, { at: number | undefined; readAt: number }>>();
  const loading = new Set<string>();
  const forced = new Map<string, Map<string, number>>();
  const suppressed = new Map<string, Set<string>>();
  const queued = new WeakMap<Host, Array<WarmCommand & { id: string }>>();
  let commandCount = 0;

  function learnHeads(host: Host): void {
    if (!ports.headActivity) return;
    const now = ports.now(), known = heads.get(host.id) ?? new Map<string, { at: number | undefined; readAt: number }>();
    heads.set(host.id, known);
    const missing = [...ports.state.bindings.values()].filter(binding => binding.hostId === host.id && binding.parentNativeSessionId === undefined)
      .map(binding => `${binding.providerId}:${binding.nativeSessionId}`).filter(key => { const seen = known.get(key); return !seen || now - seen.readAt >= WARM_HEAD_STALE_MS; });
    if (!missing.length || loading.has(host.id)) return;
    loading.add(host.id);
    void (async () => {
      let learned = false;
      for (const key of missing) {
        const at = await ports.headActivity!(host.id, key).catch(() => undefined);
        if (known.get(key)?.at !== at) learned = true;
        known.set(key, { at, readAt: ports.now() });
      }
      loading.delete(host.id);
      if (learned) ports.refresh(host);
    })();
  }

  function noteShown(hostId: string, keys: readonly string[]): void {
    const now = ports.now(), before = previousShown.get(hostId) ?? new Set<string>(), after = new Set(keys);
    const times = lastShownAt.get(hostId) ?? new Map<string, number>();
    for (const key of before) if (!after.has(key)) times.set(key, now);
    // A released session comes back to the set when a page starts showing it, not because the page that showed it when it was released is still open.
    for (const key of after) if (!before.has(key)) suppressed.get(hostId)?.delete(key);
    lastShownAt.set(hostId, times); previousShown.set(hostId, after);
  }
  function limitOf(host: Host): number { return host.warmLimit ?? WARM_DEFAULT_LIMIT; }

  function message(host: Host, shown: readonly string[]): JournalWarm {
    const limit = limitOf(host);
    const resident = host.residentBudget && host.residentCap !== undefined ? { residentCap: host.residentCap } : {};
    if (limit === 0) return { members: [], limit: 0, ...resident };
    const stopped = suppressed.get(host.id) ?? new Set<string>();
    const candidates = collectWarmCandidates({
      released: stopped,
      hostId: host.id, ...(ports.ownerSubject === undefined ? {} : { ownerSubject: ports.ownerSubject }), bindings: ports.state.bindings.values(),
      states: [...host.sessionStates?.states.values() ?? []], bots: ports.groups ? accountDirectory(ports.groups()).filter(item => item.key.startsWith('b_')).map(item => ({ key: item.key, hostId: item.hostId, providerId: item.providerId, nativeSessionId: item.nativeSessionId, ...(item.primary ? { primary: true as const } : {}) })) : [],
      teams: ports.state.teams, shown: new Set(shown), lastShownAt: lastShownAt.get(host.id) ?? new Map(),
      headActivity: new Map([...heads.get(host.id) ?? []].flatMap(([key, seen]) => seen.at === undefined ? [] : [[key, seen.at] as const])),
    });
    learnHeads(host);
    const now = ports.now(), prepared = forced.get(host.id) ?? new Map<string, number>();
    for (const candidate of candidates) if (candidate.busy) stopped.delete(candidate.sessionKey);
    for (const [key, expires] of prepared) if (expires <= now) prepared.delete(key);
    const known = new Map(candidates.map(candidate => [candidate.sessionKey, candidate.agentId] as const));
    const ranked = rankWarmSet(candidates, { now }).filter(member => !stopped.has(member.sessionKey)).map(({ sessionKey, agentId }) => ({ sessionKey, agentId }));
    const first = [...prepared.keys()].filter(key => known.has(key) && !stopped.has(key)).map(key => ({ sessionKey: key, agentId: known.get(key)! }));
    const members = [...first, ...ranked.filter(member => !prepared.has(member.sessionKey))].slice(0, JOURNAL_WARM_MAX_SESSIONS);
    const commands = host.presenceActions ? queued.get(host) ?? [] : [];
    return { members, limit, ...(commands.length ? { commands: commands.map(command => ({ ...command })) } : {}), ...resident };
  }
  /** The owner's command for one session of a Host; `refresh` sends it with the next set. */
  function command(host: Host, request: WarmCommand): void {
    const now = ports.now(), key = request.sessionKey;
    if (request.action === 'release') {
      const stopped = suppressed.get(host.id) ?? new Set<string>(); stopped.add(key); suppressed.set(host.id, stopped);
      forced.get(host.id)?.delete(key);
    } else {
      suppressed.get(host.id)?.delete(key);
      const prepared = forced.get(host.id) ?? new Map<string, number>(); prepared.set(key, now + WARM_FORCED_MS); forced.set(host.id, prepared);
    }
    if (host.presenceActions) queued.set(host, [...queued.get(host) ?? [], { id: `cmd-${now}-${++commandCount}`, ...request }].slice(-16));
    ports.refresh(host);
  }
  const unchanged = (host: Host, payload: unknown): boolean => lastSent.get(host) === JSON.stringify(payload);
  const sent = (host: Host, payload: unknown): void => {
    lastSent.set(host, JSON.stringify(payload));
    const delivered = new Set(((payload as { warm?: JournalWarm }).warm?.commands ?? []).map(item => item.id));
    if (delivered.size) queued.set(host, (queued.get(host) ?? []).filter(item => !delivered.has(item.id)));
  };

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
  return { message, unchanged, sent, noteShown, schedule, limitOf, command };
}
export type HostWarm = ReturnType<typeof createHostWarm>;
