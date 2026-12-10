/**
 * The background work Claude Code runs for a session between turns (background commands, backgrounded subagents, monitors), as one process reports it.
 *
 * Contract.
 * - G1 The level `background_tasks_changed` is the set: each payload replaces it, housekeeping (`ambient`) tasks left out, and ids are `task_id`.
 * - G2 Until a level arrives from this process, the edges are the set: `task_started` with `is_backgrounded` adds a task (not ambient, not
 *   skip_transcript), a `task_updated` that backgrounds a task adds it and one that foregrounds it removes it, and a terminal status or a
 *   `task_notification` removes it. A process that sends the level and the edges (2.1.335 on macOS) is read by its level; one that sends only the
 *   edges (item 54: 2.1.337 on Linux sent no level for a run_in_background Bash) is still read.
 * - G3 The set belongs to one process: a new process starts empty, as Claude Code sends nothing at startup.
 */
type SystemMessage = { type: string; subtype?: string; [key: string]: unknown };

const TERMINAL = new Set(['completed', 'failed', 'killed', 'stopped', 'cancelled', 'canceled', 'error']);
const id = (value: unknown): string | undefined => typeof value === 'string' && value ? value : undefined;
const record = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export class BackgroundTasks {
  private level?: string[];
  private readonly edges = new Set<string>();
  /** The background tasks running now, by id. */
  ids(): string[] { return this.level ? [...this.level] : [...this.edges]; }
  get count(): number { return this.level ? this.level.length : this.edges.size; }
  /** Takes one message of the stream; says whether it was about background tasks. */
  observe(message: SystemMessage): boolean {
    if (message.type !== 'system') return false;
    if (message.subtype === 'background_tasks_changed') {
      const tasks = Array.isArray(message.tasks) ? message.tasks : [];
      this.level = tasks.flatMap(task => { const entry = record(task); const taskId = entry && id(entry.task_id ?? entry.id); return taskId && entry.ambient !== true ? [taskId] : []; });
      return true;
    }
    const taskId = id(message.task_id);
    if (!taskId) return false;
    if (message.subtype === 'task_started') {
      if (message.is_backgrounded === true && message.ambient !== true && message.skip_transcript !== true) this.edges.add(taskId);
      return true;
    }
    if (message.subtype === 'task_notification') { this.edges.delete(taskId); return true; }
    if (message.subtype === 'task_updated') {
      const patch = record(message.patch) ?? {};
      if (patch.is_backgrounded === true) this.edges.add(taskId);
      if (patch.is_backgrounded === false || typeof patch.status === 'string' && TERMINAL.has(patch.status)) this.edges.delete(taskId);
      return true;
    }
    return false;
  }
}
