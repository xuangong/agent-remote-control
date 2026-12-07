import type { SavedTeam } from './team-delivery.js';

/** A session as the Relay names it: the Host, the provider and the session on it. */
export interface SessionLocator { hostId: string; providerId: string; nativeSessionId: string }

/**
 * The bot a session is a sub-session of: the session that owns the task the Teams record this session as the worker of.
 *
 * Contract
 * - Only a task a bot started counts. A task the person started (a Side) is the person's own conversation, which stays a bot of the
 *   groups, and so does any session no task records.
 * - A task whose owner session is not known yet names no bot.
 */
export function workParentOf(teams: readonly SavedTeam[], session: SessionLocator): SessionLocator | undefined {
  for (const team of teams) {
    if (!team.task || team.task.startedBy === 'person') continue;
    const worker = team.members[0], owner = team.members[1];
    if (worker && owner?.nativeSessionId && worker.hostId === session.hostId && worker.providerId === session.providerId && worker.nativeSessionId === session.nativeSessionId)
      return { hostId: owner.hostId, providerId: owner.providerId, nativeSessionId: owner.nativeSessionId };
  }
  return undefined;
}

/**
 * Whether a session is the worker of a sub-session that ended. Its conversation is only read from the Relay's journal: the Relay never
 * asks its Controller to resume it, for a page's open, a page showing it or a stream of it, since its folder (a worktree) may be gone.
 * A sub-session whose session works again under another live task is not ended.
 */
export function endedWorkSession(teams: readonly SavedTeam[], session: SessionLocator): boolean {
  let ended = false;
  for (const team of teams) {
    const worker = team.members[0];
    if (!team.task || !worker || worker.hostId !== session.hostId || worker.providerId !== session.providerId || worker.nativeSessionId !== session.nativeSessionId) continue;
    if (team.task.state !== 'ended') return false;
    ended = true;
  }
  return ended;
}
