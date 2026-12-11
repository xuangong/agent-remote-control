import { useMemo, useSyncExternalStore } from 'react';
import { createSyncTrace, type SyncTrace, type SyncTraceEpisode } from '@orchardworks/agent-client';

/** The "Syncing…" episodes of every conversation this page showed, kept in memory for Trace and the Replica Inspector. */
export const deviceSyncTrace: SyncTrace = createSyncTrace();

/** The episodes of one conversation, newest first; read again when the trace records a change. */
export function useSyncEpisodes(agentId: string | undefined, trace: SyncTrace = deviceSyncTrace): readonly SyncTraceEpisode[] {
  const revision = useSyncExternalStore(trace.subscribe, trace.revision);
  return useMemo(() => agentId ? trace.episodes(agentId) : [], [agentId, trace, revision]);
}
