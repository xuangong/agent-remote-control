import { UNSUPPORTED } from '@orchardworks/agent-remote-protocol';
import { planWarm, retryAfterMs, underPressure, WARM_CONCURRENCY, WARM_FAILURE_CAP, type WarmPressure } from './warm-policy.js';

/**
 * Warm keeper: keeps the sessions the Relay ranked resident on this Controller ahead of the person, within the budget of `warm-policy.ts`.
 *
 * Contract.
 * - K1 `update` takes the complete ranked set and the limit the Relay sent (the shown-sessions message): it replaces the set before. A member
 *   that left the set loses its failure history, so a member that came back is tried afresh. It runs a pass at once.
 * - K2 A pass (`update`, `tick`, and the end of every start) asks the policy for a plan and carries it out: the admitted members are exempt
 *   from idle release (`exempt`, the same exemption a shown session has), the members to start are attached through `attach`, and the ones
 *   to evict are released through `release`. Nothing happens while the Controller is not `usable` (closed, or not connected to the Relay).
 * - K3 A start that fails, or a resident member that disappeared by itself (a native exit), counts as a failure of that member: its next start
 *   waits `retryAfterMs(failures)`. After `WARM_FAILURE_CAP` failures the member is capped, one incident is recorded, and it is left alone until it
 *   leaves the set. A member resident for `WARM_STABLE_MS` has no failures. A member this keeper released is not a failure.
 * - K4 After an eviction under pressure no member starts for `WARM_COOLDOWN_MS`, and the members shed are admitted again once the pressure is gone.
 * - K6 `command` carries out what the owner asked for one member, once per command id: `prepare` and `retry` forget its failure history and run a pass at once (the Relay put the member in the set, so the pass attaches it);
 *   `release` closes its runtime now through `releaseNow`, even while a page shows or holds it (the owner asks from the bot's own page), which is not a failure. A member with a running turn or a pending
 *   interaction is not released: the command answers false.
 * - K7 `yield` releases one member for the Host's resident budget: it is no failure, and it stays shed (not admitted again) until neither pressure nor
 *   the budget's hold remains. The limit the Relay sent is bounded by the budget's cap (`cap`), so the keeper never keeps more members than the Host allows.
 * - K5 `view` says what the person may be told: the limit, how many admitted members are resident now, how many are starting and how many are capped.
 *
 * Ports: the clock, residency and busyness of a member, the attach, the exemption, the idle release and the release now, the pressure, the incident sink and the timer.
 */
export const WARM_STABLE_MS = 120_000;
export const WARM_COOLDOWN_MS = 60_000;
export const WARM_PASS_MS = 5_000;

export interface WarmMember { key: string; agentId: string; providerId: string; nativeSessionId: string }
export interface WarmKeeperPorts {
  now(): number;
  usable(): boolean;
  resident(member: WarmMember): boolean;
  /** A turn runs, or an interaction waits for the person. */
  busy(member: WarmMember): boolean;
  /** Opens the member's native session and registers it; settles when it is resident. */
  attach(member: WarmMember): Promise<void>;
  exempt(keys: ReadonlySet<string>): void;
  release(member: WarmMember): void;
  /** Closes the member's runtime now, whoever shows or holds it; its history stays readable and the next use opens it again. */
  releaseNow(member: WarmMember): void;
  pressure(): WarmPressure;
  incident(event: { code: 'warm_resume_failed'; providerId: string; nativeSessionId: string; failures: number }): void;
  schedule?(pass: () => void, ms: number): () => void;
  concurrency?: number;
  /** The Host's resident cap, which bounds the Relay's limit (K7). */
  cap?(): number;
}
export interface WarmView { enabled: boolean; limit: number; warm: number; starting: number; capped: number; members: number }

/** The members of a Relay message: provider and native session come from the journal's session key, `<providerId>:<nativeSessionId>`. */
export function parseWarmMembers(entries: ReadonlyArray<{ sessionKey: string; agentId: string }>): WarmMember[] {
  return entries.flatMap(({ sessionKey, agentId }) => {
    const at = sessionKey.indexOf(':');
    return at > 0 && at < sessionKey.length - 1 ? [{ key: sessionKey, agentId, providerId: sessionKey.slice(0, at), nativeSessionId: sessionKey.slice(at + 1) }] : [];
  });
}

interface Failures { count: number; nextAt: number; capped: boolean }

export function createWarmKeeper(ports: WarmKeeperPorts) {
  let members: WarmMember[] = [];
  let limit = 0;
  const failures = new Map<string, Failures>();
  const starting = new Set<string>();
  const handled: string[] = [];
  const wasResident = new Map<string, number>();
  let shed = new Set<string>();
  let lastShedAt = Number.NEGATIVE_INFINITY;
  let admitted: string[] = [];
  let exempted: string | undefined;
  let closed = false;
  const schedule = ports.schedule ?? ((pass, ms) => { const timer = setInterval(pass, ms); timer.unref?.(); return () => clearInterval(timer); });

  function fail(member: WarmMember): void {
    const now = ports.now();
    const state = failures.get(member.key) ?? { count: 0, nextAt: 0, capped: false };
    failures.set(member.key, state);
    if (state.capped) return;
    state.count += 1;
    state.nextAt = now + retryAfterMs(state.count);
    if (state.count >= WARM_FAILURE_CAP) {
      state.capped = true;
      try { ports.incident({ code: 'warm_resume_failed', providerId: member.providerId, nativeSessionId: member.nativeSessionId, failures: state.count }); }
      catch { /* An incident sink that fails changes nothing. */ }
    }
  }

  function observe(): void {
    const now = ports.now();
    for (const member of members) {
      const resident = ports.resident(member);
      const since = wasResident.get(member.key);
      if (resident && since === undefined) wasResident.set(member.key, now);
      else if (resident && since !== undefined && now - since >= WARM_STABLE_MS) failures.delete(member.key);
      else if (!resident && since !== undefined && !starting.has(member.key)) { wasResident.delete(member.key); fail(member); }
    }
  }

  function pass(): void {
    if (closed || !ports.usable()) return;
    observe();
    const now = ports.now();
    const pressure = ports.pressure();
    if (!underPressure(pressure) && !pressure.hold && shed.size) shed = new Set();
    const unavailable = new Set(members.filter(member => { const state = failures.get(member.key); return state !== undefined && (state.capped || state.nextAt > now); }).map(member => member.key));
    const plan = planWarm({
      ranked: members.map(member => member.key), limit: Math.min(limit, ports.cap?.() ?? limit), resident: new Set(members.filter(member => ports.resident(member)).map(member => member.key)), starting,
      busy: new Set(members.filter(member => ports.busy(member)).map(member => member.key)), unavailable, shed, pressure,
      concurrency: ports.concurrency ?? WARM_CONCURRENCY, coolingDown: now - lastShedAt < WARM_COOLDOWN_MS,
    });
    admitted = plan.admitted;
    const exemption = JSON.stringify(plan.admitted);
    if (exemption !== exempted) { exempted = exemption; ports.exempt(new Set(plan.admitted)); }
    const byKey = new Map(members.map(member => [member.key, member] as const));
    for (const key of plan.evict) {
      const member = byKey.get(key)!;
      wasResident.delete(key);
      if (underPressure(pressure)) { shed.add(key); lastShedAt = now; }
      try { ports.release(member); } catch { /* A release that fails leaves the member to the idle rule. */ }
    }
    for (const key of plan.start) {
      const member = byKey.get(key)!;
      starting.add(key);
      void ports.attach(member).then(
        () => { wasResident.set(key, ports.now()); },
        () => { fail(member); },
      ).finally(() => { starting.delete(key); pass(); });
    }
  }

  const cancel = schedule(pass, WARM_PASS_MS);
  return {
    update(next: { members: readonly WarmMember[]; limit: number }): void {
      members = [...next.members];
      limit = Math.max(0, Math.floor(next.limit));
      const keys = new Set(members.map(member => member.key));
      for (const key of [...failures.keys()]) if (!keys.has(key)) failures.delete(key);
      for (const key of [...wasResident.keys()]) if (!keys.has(key)) wasResident.delete(key);
      shed = new Set([...shed].filter(key => keys.has(key)));
      pass();
    },
    tick: pass,
    view(): WarmView {
      return { enabled: limit > 0, limit, warm: members.filter(member => admitted.includes(member.key) && ports.resident(member)).length, starting: starting.size,
        capped: members.filter(member => failures.get(member.key)?.capped === true).length, members: members.length };
    },
    command(command: { id: string; action: 'prepare' | 'retry' | 'release' | typeof UNSUPPORTED; member: WarmMember }): boolean {
      // A command a later Relay added and this Controller does not know does nothing (protocol.md, "Enumerated values").
      if (closed || handled.includes(command.id) || command.action === UNSUPPORTED) return false;
      handled.push(command.id); if (handled.length > 64) handled.shift();
      const { member } = command;
      if (command.action === 'release') {
        if (ports.busy(member)) return false;
        wasResident.delete(member.key); shed.delete(member.key);
        try { ports.releaseNow(member); } catch { /* A release that fails leaves the member to the idle rule. */ }
        return true;
      }
      failures.delete(member.key);
      pass();
      return true;
    },
    /** The member's place among those admitted now, 0 best; undefined when it is not admitted. */
    rank(key: string): number | undefined { const index = admitted.indexOf(key); return index < 0 ? undefined : index; },
    /** K7: the budget releases this member; it is no failure and stays shed while the budget holds. */
    yield(key: string): boolean {
      const member = members.find(item => item.key === key);
      if (closed || !member || ports.busy(member)) return false;
      wasResident.delete(key); shed.add(key); lastShedAt = ports.now();
      try { ports.releaseNow(member); } catch { /* A release that fails leaves the member to the idle rule. */ }
      return true;
    },
    /** The keeper gave up on this member (the key is the journal's session key). */
    capped(key: string): boolean { return failures.get(key)?.capped === true; },
    close(): void { closed = true; cancel(); },
  };
}
export type WarmKeeper = ReturnType<typeof createWarmKeeper>;
