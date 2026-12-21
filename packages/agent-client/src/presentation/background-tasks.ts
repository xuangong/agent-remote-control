/**
 * The background-work line of a conversation (`conversation-column.md` V22): one line above the composer while the session's CLI runs work
 * beside its turns, which opens to each task. One rule for every conversation, whatever started it; the line is absent when nothing runs.
 */
import type { AgentBackgroundTask } from '@orchardworks/agent-remote-protocol';

/** An ended task stays in the opened list this long after it ended, beside those that still run. */
export const BACKGROUND_ENDED_SHOWN_MS = 30 * 60_000;

export interface BackgroundTaskRow {
  id: string;
  kind: AgentBackgroundTask['kind'];
  title: string;
  status: AgentBackgroundTask['status'];
  running: boolean;
  /** How long it ran, or has run so far, in whole minutes. */
  minutes: number;
  seconds?: number;
}
export interface BackgroundTaskLine {
  /** How many run now: the line's count. */
  running: number;
  /** The running ones in the order they started, then those that ended in the last half hour, the latest first. */
  rows: BackgroundTaskRow[];
}

/** The line for a runtime's background tasks at `now`, optionally keeping the results after the last task ends. */
export function backgroundTaskLine(tasks: readonly AgentBackgroundTask[] | undefined, now: number, showResults = false): BackgroundTaskLine | undefined {
  const running = (tasks ?? []).filter(task => task.status === 'running');
  if (!running.length && !showResults) return undefined;
  const ended = (tasks ?? []).filter(task => task.status !== 'running' && task.endedAt !== undefined && now - Date.parse(task.endedAt) < BACKGROUND_ENDED_SHOWN_MS)
    .sort((a, b) => Date.parse(b.endedAt!) - Date.parse(a.endedAt!));
  if (!running.length && !ended.length) return undefined;
  const row = (task: AgentBackgroundTask): BackgroundTaskRow => {
    const to = task.status === 'running' ? now : Date.parse(task.endedAt ?? task.startedAt);
    const seconds = Math.max(0, Math.floor((to - Date.parse(task.startedAt)) / 1000));
    return { id: task.id, kind: task.kind, title: task.title, status: task.status, running: task.status === 'running',
      minutes: Math.floor(seconds / 60), ...(showResults && seconds < 60 ? { seconds } : {}) };
  };
  return { running: running.length, rows: [...[...running].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt)).map(row), ...ended.map(row)] };
}
