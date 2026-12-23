/**
 * Delegated work: what works for a bot session outside its own turn, as one rule for every surface that shows it. The presence dot's halo and its words
 * (`DelegatedWork`), the conversation's fold of sub-sessions and subagents, and the details all read a child's state through these functions, so they agree.
 *
 * - A sub-session (a bot's task, `TaskView`) reads as `subSessionActivity` says, the rule `get_sub_session_status` answers its bot with: it works while it
 *   is working or queued, needs the person while it waits for input, is idle holding its context, or ended.
 * - A native subagent reads as `nativeChildFacts` says: running or starting works, waiting needs the person.
 */
import { subSessionActivity, type DelegatedWork, type TaskView } from '@orchardworks/agent-remote-protocol';
import { nativeChildFacts, type ChildListFacts } from './child-list.js';

export function subSessionFacts(task: Pick<TaskView, 'state' | 'currentStep' | 'title' | 'updatedAt'>): ChildListFacts {
  return { title: task.title, state: subSessionActivity(task), activityAt: task.updatedAt };
}

/** How long a sub-session has been idle, in the unit that reads best (`12 min`, `2 h`, `3 d`). */
export function idleFor(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return minutes < 60 ? `${minutes} min` : minutes < 24 * 60 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / (24 * 60))} d`;
}

/** How many sub-sessions and subagents work now. */
export function delegatedWork(subSessions: readonly Pick<TaskView, 'state' | 'currentStep' | 'title' | 'updatedAt'>[], subagents: readonly Parameters<typeof nativeChildFacts>[0][]): DelegatedWork {
  return { subSessions: subSessions.filter(task => subSessionFacts(task).state === 'working').length, subagents: subagents.filter(child => nativeChildFacts(child).state === 'working').length };
}
