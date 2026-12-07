/**
 * Delegated work: what works for a bot session outside its own turn, as one rule for every surface that shows it. The presence dot's halo and its words
 * (`DelegatedWork`), the conversation's fold of sub-sessions and subagents, and the details all read a child's state through these functions, so they agree.
 *
 * - A sub-session (a bot's task, `TaskView`) works while it is working or queued, needs the person while it waits for input, is idle holding its context, or ended.
 * - A native subagent reads as `nativeChildFacts` says: running or starting works, waiting needs the person.
 */
import type { DelegatedWork, TaskView } from '@orchardworks/agent-remote-protocol';
import { nativeChildFacts, type ChildListFacts } from './child-list.js';

export function subSessionFacts(task: Pick<TaskView, 'state' | 'title' | 'updatedAt'>): ChildListFacts {
  const state = task.state === 'working' || task.state === 'queued' ? 'working' : task.state === 'needs_input' ? 'needs_you' : task.state === 'idle' ? 'idle' : 'ended';
  return { title: task.title, state, activityAt: task.updatedAt };
}

/** How many sub-sessions and subagents work now. */
export function delegatedWork(subSessions: readonly Pick<TaskView, 'state' | 'title' | 'updatedAt'>[], subagents: readonly Parameters<typeof nativeChildFacts>[0][]): DelegatedWork {
  return { subSessions: subSessions.filter(task => subSessionFacts(task).state === 'working').length, subagents: subagents.filter(child => nativeChildFacts(child).state === 'working').length };
}
