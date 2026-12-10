import { describe, expect, it } from 'vitest';
import { BackgroundTasks } from './background-tasks.js';

// What Claude Code reports of the background work it runs between turns, per process (item 54).
const level = (tasks: Array<Record<string, unknown>>) => ({ type: 'system', subtype: 'background_tasks_changed', tasks });
const started = (task_id: string, extra: Record<string, unknown> = {}) => ({ type: 'system', subtype: 'task_started', task_id, is_backgrounded: true, task_type: 'local_bash', ...extra });

describe('background tasks (G1 to G3)', () => {
  it('reads the level by task_id, leaving housekeeping out, and each payload replaces it (G1)', () => {
    const tasks = new BackgroundTasks();
    tasks.observe(level([{ task_id: 'b1', task_type: 'local_bash' }, { task_id: 'watch', ambient: true }]));
    expect(tasks.ids()).toEqual(['b1']);
    tasks.observe(started('b2'));
    expect(tasks.ids()).toEqual(['b1']);
    tasks.observe(level([]));
    expect(tasks.count).toBe(0);
  });

  it('reads the edges while no level came: a backgrounded start adds, a notification or a terminal update removes (G2)', () => {
    const tasks = new BackgroundTasks();
    tasks.observe(started('b1'));
    tasks.observe(started('fg', { is_backgrounded: false }));
    tasks.observe(started('hk', { ambient: true }));
    tasks.observe({ type: 'system', subtype: 'task_updated', task_id: 'a1', patch: { is_backgrounded: true } });
    expect(tasks.ids().sort()).toEqual(['a1', 'b1']);
    tasks.observe({ type: 'system', subtype: 'task_notification', task_id: 'b1', status: 'completed' });
    tasks.observe({ type: 'system', subtype: 'task_updated', task_id: 'a1', patch: { status: 'killed' } });
    expect(tasks.count).toBe(0);
  });

  it('ignores what is not about background tasks', () => {
    const tasks = new BackgroundTasks();
    expect(tasks.observe({ type: 'assistant' })).toBe(false);
    expect(tasks.observe({ type: 'system', subtype: 'init' })).toBe(false);
    expect(tasks.count).toBe(0);
  });
});
