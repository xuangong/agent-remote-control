import { createContext } from 'react';
import type { Team } from '@orchardworks/agent-remote-protocol';
import { sessionKey } from './session-tree.js';

/**
 * Ended work sessions: the sessions of sub-sessions a bot started whose Team ended, as the Relay's Teams say.
 *
 * Contract
 * - An ended work session opens read-only from the Relay's journal and is never attached or resumed: its folder (a worktree) may be gone.
 * - A session counts as ended only when every sub-session that records it as its worker ended; a Side the person started is never one.
 * - When no history of it is kept (the Relay refused its read-only open), it cannot be opened: the conversation records that once in
 *   `unopenableSessions`, and its row says so and offers Remove. The record lasts while the page runs.
 */
interface Ref { hostId?: string; providerId: string; nativeSessionId: string }
export interface EndedWorkSessions {
  /** When the session's sub-session ended, or undefined while it lasts or when it is no sub-session's. */
  endedAt(session: Ref): number | undefined;
}
export const noEndedWorkSessions: EndedWorkSessions = { endedAt: () => undefined };
/** The page provides it from the Relay's Teams; a conversation reads it to open an ended work session read-only. */
export const EndedWorkSessionsContext = createContext<EndedWorkSessions>(noEndedWorkSessions);

export function endedWorkSessions(tasks: readonly Team[] | undefined): EndedWorkSessions {
  const ended = new Map<string, number>(), live = new Set<string>();
  for (const team of tasks ?? []) {
    const worker = team.members[0];
    if (!team.task || team.task.startedBy === 'person' || !worker?.nativeSessionId) continue;
    const key = sessionKey({ hostId: worker.hostId, providerId: worker.providerId, nativeSessionId: worker.nativeSessionId });
    if (team.task.state !== 'ended') { live.add(key); continue; }
    ended.set(key, Math.max(ended.get(key) ?? 0, team.task.updatedAt));
  }
  return { endedAt: session => { const key = sessionKey({ ...session, hostId: session.hostId ?? 'local' }); return live.has(key) ? undefined : ended.get(key); } };
}

/** The ended sessions of which no history is kept, by session key, with the rows that read them told of each change. */
function createUnopenable() {
  const keys = new Set<string>(), listeners = new Set<() => void>();
  let version = 0;
  return {
    has: (session: Ref) => keys.has(sessionKey({ ...session, hostId: session.hostId ?? 'local' })),
    add(session: Ref) {
      const key = sessionKey({ ...session, hostId: session.hostId ?? 'local' });
      if (keys.has(key)) return;
      keys.add(key); version++;
      for (const listener of listeners) listener();
    },
    /** A snapshot that changes whenever the set does, for `useSyncExternalStore`. */
    version: () => version,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
export const unopenableSessions = createUnopenable();
