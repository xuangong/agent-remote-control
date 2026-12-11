/**
 * Sync meter: how long a page's "Syncing…" lasts, and what it waited on, so a slow one explains itself.
 *
 * Contract.
 * - M1 An episode begins when `syncing` becomes true and ends when it becomes false. The stage it is in is `connection` (the stream is not connected), `attach` (the page
 *   waits for its agent id), `first_page` (connected, waiting for the Relay's first journal page) or `host` (its Host is offline).
 * - M2 An episode that ends having lasted `slowMs` (3 s) or more returns one `SyncSlow` as it ends: its whole duration, the stage it spent the most time in, and the time
 *   spent in each stage it was in (`spent`).
 * - M3 An episode still going after `openMs` (15 s) returns one `SyncSlow` marked `open` with what it spent so far, and nothing when it ends: a page closed while syncing is
 *   still heard from.
 * - M4 It holds nothing but durations and stage names.
 *
 * Pure: the time is the caller's.
 */
import { SYNC_OPEN_REPORT_MS, SYNC_SLOW_MS, type SyncSlow } from '@orchardworks/agent-remote-protocol';

export type SyncStage = SyncSlow['stage'];
export interface SyncObservation { syncing: boolean; stage: SyncStage }

export function createSyncMeter(options: { slowMs?: number; openMs?: number } = {}) {
  const slowMs = options.slowMs ?? SYNC_SLOW_MS, openMs = options.openMs ?? SYNC_OPEN_REPORT_MS;
  let episode: { startedAt: number; at: number; stage: SyncStage; spent: Partial<Record<SyncStage, number>>; reported: boolean } | undefined;
  const report = (current: NonNullable<typeof episode>, now: number, open: boolean): SyncSlow => {
    const spent = Object.fromEntries(Object.entries(current.spent).filter(([, ms]) => ms > 0)) as Partial<Record<SyncStage, number>>;
    const stage = (Object.entries(spent) as Array<[SyncStage, number]>).sort((a, b) => b[1] - a[1])[0]?.[0] ?? current.stage;
    return { ms: now - current.startedAt, stage, spent, ...(open ? { open: true as const } : {}) };
  };
  return {
    observe(observation: SyncObservation, now: number): SyncSlow | undefined {
      if (!observation.syncing) {
        const ended = episode;
        episode = undefined;
        if (!ended || ended.reported) return undefined;
        ended.spent[ended.stage] = (ended.spent[ended.stage] ?? 0) + now - ended.at;
        return now - ended.startedAt >= slowMs ? report(ended, now, false) : undefined;
      }
      if (!episode) episode = { startedAt: now, at: now, stage: observation.stage, spent: {}, reported: false };
      episode.spent[episode.stage] = (episode.spent[episode.stage] ?? 0) + now - episode.at;
      episode.at = now;
      episode.stage = observation.stage;
      if (episode.reported || now - episode.startedAt < openMs) return undefined;
      episode.reported = true;
      return report(episode, now, true);
    },
  };
}
export type SyncMeter = ReturnType<typeof createSyncMeter>;
