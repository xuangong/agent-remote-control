/**
 * Sync meter: how long a page's "Syncing…" lasts, and what it waited on, so a slow one explains itself.
 *
 * Contract.
 * - M1 An episode begins when `syncing` becomes true and ends when it becomes false. The stage it is in is `connection` (the stream is not connected), `attach` (the page
 *   waits for its agent id) or `first_page` (connected, waiting for the Relay's first journal page).
 * - M2 `observe` returns a `SyncSlow` once per episode: the first time the episode has lasted `slowMs` (5 s), or when it ends having lasted that long without being observed in between.
 *   It names the stage the episode spent the most time in. It holds nothing but durations and stage names.
 *
 * Pure: the time is the caller's.
 */
import { SYNC_SLOW_MS, type SyncSlow } from '@orchardworks/agent-remote-protocol';

export type SyncStage = SyncSlow['stage'];
export interface SyncObservation { syncing: boolean; stage: SyncStage }

export function createSyncMeter(options: { slowMs?: number } = {}) {
  const slowMs = options.slowMs ?? SYNC_SLOW_MS;
  let episode: { startedAt: number; at: number; stage: SyncStage; spent: Record<SyncStage, number>; reported: boolean } | undefined;
  const longest = (spent: Record<SyncStage, number>): SyncStage => (Object.entries(spent) as Array<[SyncStage, number]>).sort((a, b) => b[1] - a[1])[0]![0];
  return {
    observe(observation: SyncObservation, now: number): SyncSlow | undefined {
      if (!observation.syncing) {
        const ended = episode;
        episode = undefined;
        if (!ended || ended.reported) return undefined;
        ended.spent[ended.stage] += now - ended.at;
        return now - ended.startedAt >= slowMs ? { ms: now - ended.startedAt, stage: longest(ended.spent) } : undefined;
      }
      if (!episode) episode = { startedAt: now, at: now, stage: observation.stage, spent: { connection: 0, attach: 0, first_page: 0 }, reported: false };
      episode.spent[episode.stage] += now - episode.at;
      episode.at = now;
      episode.stage = observation.stage;
      if (episode.reported || now - episode.startedAt < slowMs) return undefined;
      episode.reported = true;
      return { ms: now - episode.startedAt, stage: longest(episode.spent) };
    },
  };
}
export type SyncMeter = ReturnType<typeof createSyncMeter>;
