import type { HostSummary, HostTrendDirection } from '@orchardworks/agent-remote-protocol';

/**
 * What `list_hosts` and `read_host` show of a Host's background summary, as small as scheduling needs.
 *
 * Contract: `placeSummary` keeps the aggregates of the machine (now, 15 minute trend), the totals of this Host's Controller sessions, and
 * the stability of its uplink; shares are rounded to whole percent and cores' worth to two places. It never carries another program:
 * the summary it reads has no such field, and the output is built field by field, so nothing else can pass through. `sessionLines`
 * is the longer `read_host` list, naming each Controller session by who owns it, through the `ownerOf` port.
 */
export interface PlaceSummary {
  now?: { cpu?: number; memory?: { used: number; total: number }; swap?: { used: number; total: number }; loadAverage?: number[] };
  trend15m?: { minutes: number; cpu?: { min: number; avg: number; max: number }; memory?: { min: number; avg: number; max: number }; direction: HostTrendDirection };
  controllerSessions?: { count: number; cpu: number; memory: number };
  /** The drop counts are absent while the Host is reconnecting and its Controller cannot be asked. */
  stability?: { drops1h?: DropCount; drops24h?: DropCount; lastDropAt?: number; reconnecting?: true };
}
export interface DropCount { total: number; byReason: Array<{ reason: string; count: number }> }
/** One Controller session as `read_host` lists it. `by` is a bot's name, or `work session of <bot>`, or `session of the person`. */
export interface SessionLine { title?: string; by: string; provider: string; cpu: number; memory: number; /** The caller's own sub-session: the id its tools take. */ id?: string }

const percent = (value: number) => Math.round(value * 100) / 100;
const range = (value: { min: number; avg: number; max: number } | undefined) => value ? { min: percent(value.min), avg: percent(value.avg), max: percent(value.max) } : undefined;

export function placeSummary(summary: HostSummary): PlaceSummary {
  const { now, trend, sessions, stability } = summary;
  return {
    ...(now && Object.keys(now).length ? { now: { ...(now.cpu === undefined ? {} : { cpu: percent(now.cpu) }), ...(now.memory ? { memory: { used: now.memory.used, total: now.memory.total } } : {}),
      ...(now.swap ? { swap: { used: now.swap.used, total: now.swap.total } } : {}), ...(now.loadAverage ? { loadAverage: [...now.loadAverage] } : {}) } } : {}),
    ...(trend ? { trend15m: { minutes: Math.max(1, Math.round(trend.spanMs / 60_000)), ...(trend.cpu ? { cpu: range(trend.cpu)! } : {}), ...(trend.memory ? { memory: range(trend.memory)! } : {}), direction: trend.direction } } : {}),
    controllerSessions: { count: sessions.count, cpu: percent(sessions.cpu), memory: sessions.memory },
    stability: { drops1h: dropCount(stability.drops1h), drops24h: dropCount(stability.drops24h), ...(stability.lastDropAt === undefined ? {} : { lastDropAt: stability.lastDropAt }) },
  };
}
const dropCount = (drops: DropCount): DropCount => ({ total: drops.total, byReason: drops.byReason.map(({ reason, count }) => ({ reason, count })) });

export function sessionLines(summary: HostSummary, ownerOf: (providerId: string, nativeSessionId: string) => { by: string; id?: string }): SessionLine[] {
  return summary.sessions.top.map(session => {
    const owner = ownerOf(session.providerId, session.nativeSessionId);
    return { ...(session.title ? { title: session.title } : {}), by: owner.by, provider: session.providerId, cpu: percent(session.cpu), memory: session.memory, ...(owner.id ? { id: owner.id } : {}) };
  });
}
