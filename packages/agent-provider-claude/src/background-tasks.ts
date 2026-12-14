import type { AgentBackgroundTask } from '@orchardworks/agent-provider-sdk';

/** At most this many tasks are listed: every running one, then the most recently ended. */
export const BACKGROUND_TASKS_LISTED = 50;
const TITLE_MAX = 1000;

type Kind = AgentBackgroundTask['kind'];
/**
 * The kind of a Claude Code task by its native type, or undefined for a subagent: a subagent is a child session (`childSessions`), never
 * background work of its parent. Claude Code names shell tasks `local_bash` and labels them `shell` in summaries.
 */
export function claudeTaskKind(type: string | undefined): Kind | undefined {
  const value = (type ?? '').toLowerCase();
  if (/agent|teammate/.test(value)) return undefined;
  if (/bash|shell/.test(value)) return 'command';
  if (/monitor/.test(value)) return 'monitor';
  if (/workflow/.test(value)) return 'workflow';
  return 'other';
}

interface Task extends AgentBackgroundTask { order: number }
const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value : undefined;
const clip = (value: string) => value.length > TITLE_MAX ? value.slice(0, TITLE_MAX - 1) + '…' : value;
const ended = (status: unknown): AgentBackgroundTask['status'] | undefined => status === 'completed' ? 'completed' : status === 'failed' ? 'failed'
  : status === 'stopped' || status === 'killed' ? 'stopped' : undefined;

/**
 * The background work of one Claude Code process, from its own events: `background_tasks_changed` is the set that runs now (replace
 * semantics, housekeeping tasks marked ambient and left out), `task_started` names a task, `task_notification` and `task_updated` say how one
 * ended, and the Stop hook's `session_crons` are the scheduled wake-ups. The set is per process: a new runtime starts empty.
 */
export class ClaudeBackgroundTasks {
  private readonly tasks = new Map<string, Task>();
  /** Ids Claude Code reported as ambient or as a subagent: never listed. */
  private readonly hidden = new Set<string>();
  private order = 0;
  constructor(private readonly changed: () => void, private readonly now: () => number = Date.now) {}

  list(): AgentBackgroundTask[] {
    const all = [...this.tasks.values()];
    const running = all.filter(task => task.status === 'running').sort((a, b) => a.order - b.order);
    const done = all.filter(task => task.status !== 'running').sort((a, b) => Date.parse(b.endedAt ?? '') - Date.parse(a.endedAt ?? '') || b.order - a.order);
    return [...running, ...done].slice(0, BACKGROUND_TASKS_LISTED).map(({ order: _order, ...task }) => task);
  }

  /**
   * Whether the message is the first word that a listed task finished or failed. Claude Code wakes the session to report such a task when no turn
   * runs (a turn of its own, `origin.kind` `task-notification`), and says so first (`task_updated`, then `task_notification`); a stopped task it
   * does not report. Read before `consume` takes the message.
   */
  reportsEnd(message: Record<string, any>): boolean {
    if (message.type !== 'system' || message.parent_tool_use_id) return false;
    const status = message.subtype === 'task_notification' ? message.status : message.subtype === 'task_updated' ? message.patch?.status : undefined;
    const task = this.tasks.get(text(message.task_id) ?? '');
    return (status === 'completed' || status === 'failed') && task?.status === 'running' && task.kind !== 'scheduled';
  }

  /** How many run now: the same work the runtime counts as active between turns. */
  running(): number { return [...this.tasks.values()].filter(task => task.status === 'running').length; }

  consume(message: Record<string, any>): void {
    if (message.type !== 'system' || message.parent_tool_use_id) return;
    if (message.subtype === 'background_tasks_changed' && Array.isArray(message.tasks)) {
      const live = new Set<string>();
      let change = false;
      for (const task of message.tasks) {
        const id = text(task?.task_id);
        if (!id) continue;
        const kind = claudeTaskKind(task.task_type);
        if (task.ambient || !kind) { this.hidden.add(id); if (this.tasks.delete(id)) change = true; continue; }
        live.add(id);
        change = this.start(id, kind, text(task.description)) || change;
      }
      for (const task of this.tasks.values()) if (task.status === 'running' && task.kind !== 'scheduled' && !live.has(task.id)) { this.end(task, 'completed'); change = true; }
      if (change) this.update();
      return;
    }
    const id = text(message.task_id);
    if (!id || this.hidden.has(id)) return;
    if (message.subtype === 'task_started') {
      const kind = claudeTaskKind(message.task_type);
      if (message.ambient || message.skip_transcript || !kind) { this.hidden.add(id); return; }
      if (this.start(id, kind, text(message.description))) this.update();
      return;
    }
    const task = this.tasks.get(id);
    if (!task) return;
    if (message.subtype === 'task_notification') {
      const status = ended(message.status);
      if (status) { this.end(task, status); this.update(); }
    } else if (message.subtype === 'task_updated' && message.patch && typeof message.patch === 'object') {
      const status = ended(message.patch.status), description = text(message.patch.description);
      if (description) task.title = clip(description);
      if (status) this.end(task, status);
      if (status || description) this.update();
    }
  }

  /** The scheduled wake-ups the Stop hook lists: each one runs until a later Stop no longer lists it. */
  noteCrons(crons: ReadonlyArray<{ id?: unknown; prompt?: unknown }>): void {
    const live = new Set<string>();
    let change = false;
    for (const cron of crons) {
      const id = text(cron.id);
      if (!id) continue;
      live.add(`cron:${id}`);
      change = this.start(`cron:${id}`, 'scheduled', text(cron.prompt)?.split('\n')[0]) || change;
    }
    for (const task of this.tasks.values()) if (task.kind === 'scheduled' && task.status === 'running' && !live.has(task.id)) { this.end(task, 'completed'); change = true; }
    if (change) this.update();
  }

  private start(id: string, kind: Kind, title: string | undefined): boolean {
    const task = this.tasks.get(id);
    if (task) {
      if (!title || task.title) return false;
      task.title = clip(title); return true;
    }
    this.tasks.set(id, { id, kind, title: clip(title ?? ''), startedAt: new Date(this.now()).toISOString(), status: 'running', order: ++this.order });
    return true;
  }

  private end(task: Task, status: AgentBackgroundTask['status']): void {
    // The level signal usually comes before the notification: the notification's word on how it ended wins, its time does not move.
    if (task.status === 'running') task.endedAt = new Date(this.now()).toISOString();
    task.status = status;
  }

  private update(): void {
    // Ended tasks beyond the list's room are forgotten, the oldest first.
    const listed = new Set(this.list().map(task => task.id));
    for (const id of [...this.tasks.keys()]) if (!listed.has(id)) this.tasks.delete(id);
    this.changed();
  }
}
