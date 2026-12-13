import { describe, expect, it } from 'vitest';
import { BACKGROUND_TASKS_LISTED, ClaudeBackgroundTasks, claudeTaskKind } from './background-tasks.js';

const at = (minute: number) => Date.parse('2026-12-13T12:00:00.000Z') + minute * 60_000;
function tracker() {
  let now = at(0), changes = 0;
  const tasks = new ClaudeBackgroundTasks(() => { changes++; }, () => now);
  return { tasks, advance: (minute: number) => { now = at(minute); }, changes: () => changes };
}
const level = (...tasks: Array<{ task_id: string; task_type: string; description: string; ambient?: boolean }>) => ({ type: 'system', subtype: 'background_tasks_changed', tasks, session_id: 's' });
const started = (task_id: string, task_type: string, description: string, extra: Record<string, unknown> = {}) => ({ type: 'system', subtype: 'task_started', task_id, task_type, description, session_id: 's', ...extra });
const notification = (task_id: string, status: string) => ({ type: 'system', subtype: 'task_notification', task_id, status, output_file: '', summary: '', session_id: 's' });

describe('ClaudeBackgroundTasks', () => {
  it('lists a background command from its start, with its description and start time, and says when its set changed', () => {
    const { tasks, changes } = tracker();
    tasks.consume(started('b1', 'local_bash', 'Run the e2e suite 30 times'));
    tasks.consume(level({ task_id: 'b1', task_type: 'local_bash', description: 'Run the e2e suite 30 times' }));
    expect(tasks.list()).toEqual([{ id: 'b1', kind: 'command', title: 'Run the e2e suite 30 times', startedAt: '2026-12-13T12:00:00.000Z', status: 'running' }]);
    expect(tasks.running()).toBe(1);
    expect(changes()).toBe(1);
  });

  it('ends a task the level no longer lists, and its notification says how it ended without moving its end time', () => {
    const { tasks, advance } = tracker();
    tasks.consume(level({ task_id: 'b1', task_type: 'local_bash', description: 'probe' }));
    advance(4);
    tasks.consume(level());
    advance(5);
    tasks.consume(notification('b1', 'failed'));
    expect(tasks.list()).toEqual([{ id: 'b1', kind: 'command', title: 'probe', startedAt: '2026-12-13T12:00:00.000Z', status: 'failed', endedAt: '2026-12-13T12:04:00.000Z' }]);
    expect(tasks.running()).toBe(0);
  });

  it('ends a task by its notification alone, and by task_updated with a killed status', () => {
    const { tasks } = tracker();
    tasks.consume(started('b1', 'local_bash', 'one'));
    tasks.consume(started('m1', 'monitor_mcp', 'Watch the deploy'));
    tasks.consume(notification('b1', 'completed'));
    tasks.consume({ type: 'system', subtype: 'task_updated', task_id: 'm1', patch: { status: 'killed' }, session_id: 's' });
    expect(tasks.list().map(task => [task.id, task.kind, task.status])).toEqual([['m1', 'monitor', 'stopped'], ['b1', 'command', 'completed']]);
  });

  it('leaves out subagents, ambient housekeeping and tasks of a subagent: they are child sessions or no work of the person', () => {
    const { tasks, changes } = tracker();
    tasks.consume(started('a1', 'local_agent', 'Explore the repo'));
    tasks.consume(started('w1', 'local_bash', 'watch files', { ambient: true }));
    tasks.consume({ ...started('n1', 'local_bash', 'nested'), parent_tool_use_id: 'call' });
    tasks.consume(level({ task_id: 'a1', task_type: 'local_agent', description: 'Explore' }, { task_id: 'w2', task_type: 'local_bash', description: 'watcher', ambient: true }));
    expect(tasks.list()).toEqual([]);
    expect(changes()).toBe(0);
  });

  it('lists the scheduled wake-ups a Stop reports until a later Stop no longer has them', () => {
    const { tasks, advance } = tracker();
    tasks.noteCrons([{ id: 'c1', prompt: 'Check the probe again\nwith details' }]);
    expect(tasks.list()).toEqual([{ id: 'cron:c1', kind: 'scheduled', title: 'Check the probe again', startedAt: '2026-12-13T12:00:00.000Z', status: 'running' }]);
    // A level change of other tasks does not end a wake-up.
    tasks.consume(level());
    expect(tasks.running()).toBe(1);
    advance(10);
    tasks.noteCrons([]);
    expect(tasks.list()[0]).toMatchObject({ status: 'completed', endedAt: '2026-12-13T12:10:00.000Z' });
  });

  it('lists the running tasks first, then the latest ended, and forgets ended ones beyond its room', () => {
    const { tasks, advance } = tracker();
    for (let index = 0; index < BACKGROUND_TASKS_LISTED + 5; index++) {
      advance(index);
      tasks.consume(started(`b${index}`, 'local_bash', `job ${index}`));
      tasks.consume(notification(`b${index}`, 'completed'));
    }
    tasks.consume(started('live', 'local_bash', 'still running'));
    const list = tasks.list();
    expect(list).toHaveLength(BACKGROUND_TASKS_LISTED);
    expect(list[0]!.id).toBe('live');
    expect(list[1]!.id).toBe(`b${BACKGROUND_TASKS_LISTED + 4}`);
    expect(list.some(task => task.id === 'b0')).toBe(false);
  });

  it('clips a long description to 1,000 characters', () => {
    const { tasks } = tracker();
    tasks.consume(started('b1', 'local_bash', 'x'.repeat(1200)));
    expect(tasks.list()[0]!.title).toHaveLength(1000);
  });
});

describe('claudeTaskKind', () => {
  it('reads Claude Code task types as provider-neutral kinds, and a subagent as none', () => {
    expect(['local_bash', 'shell', 'monitor_mcp', 'local_workflow', 'dream', 'local_agent', 'remote_agent', 'in_process_teammate'].map(claudeTaskKind))
      .toEqual(['command', 'command', 'monitor', 'workflow', 'other', undefined, undefined, undefined]);
  });
});
