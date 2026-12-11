/**
 * Sync trace: the "Syncing…" episodes of each conversation on this device, stage by stage with the time of each change, so a slow one can be read on the device
 * itself (Trace, Replica Inspector) without the Relay.
 *
 * Contract.
 * - T1 `observe(agentId, observation, now)` takes what the sync meter takes. An episode begins when `syncing` becomes true; each change of stage starts a new step
 *   at `now`; the episode ends when `syncing` becomes false, which closes its last step.
 * - T2 It keeps the last `episodes` (10) episodes of each conversation and the last `conversations` (50) conversations observed; older ones are dropped.
 * - T3 `episodes(agentId)` lists them newest first; steps carry a stage, when it began and, once it ended, how long it lasted. Nothing but stage names and times.
 * - T4 `subscribe(listener)` is told after each change it records, and `revision()` advances with each; an observation that changes nothing does neither.
 */
import type { SyncObservation, SyncStage } from './sync-meter.js';

export interface SyncTraceStep { stage: SyncStage; at: number; ms?: number }
export interface SyncTraceEpisode { startedAt: number; endedAt?: number; steps: SyncTraceStep[] }

export function createSyncTrace(limits: { episodes?: number; conversations?: number } = {}) {
  const perConversation = limits.episodes ?? 10, conversations = limits.conversations ?? 50;
  const traces = new Map<string, SyncTraceEpisode[]>();
  const listeners = new Set<() => void>();
  let revision = 0;
  const changed = () => { revision++; for (const listener of listeners) listener(); };
  return {
    observe(agentId: string, observation: SyncObservation, now: number): void {
      const list = traces.get(agentId) ?? [];
      const current = list[0] && list[0].endedAt === undefined ? list[0] : undefined;
      if (!observation.syncing) {
        if (!current) return;
        const last = current.steps.at(-1)!;
        last.ms = now - last.at;
        current.endedAt = now;
        changed();
        return;
      }
      if (current) {
        const last = current.steps.at(-1)!;
        if (last.stage === observation.stage) return;
        last.ms = now - last.at;
        current.steps.push({ stage: observation.stage, at: now });
        changed();
        return;
      }
      list.unshift({ startedAt: now, steps: [{ stage: observation.stage, at: now }] });
      list.length = Math.min(list.length, perConversation);
      traces.delete(agentId);
      traces.set(agentId, list);
      while (traces.size > conversations) traces.delete(traces.keys().next().value!);
      changed();
    },
    episodes(agentId: string): readonly SyncTraceEpisode[] {
      return (traces.get(agentId) ?? []).map(episode => ({ ...episode, steps: episode.steps.map(step => ({ ...step })) }));
    },
    revision: (): number => revision,
    subscribe(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
export type SyncTrace = ReturnType<typeof createSyncTrace>;
