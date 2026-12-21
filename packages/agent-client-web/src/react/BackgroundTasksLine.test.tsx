// @vitest-environment jsdom
import { act } from 'react';
import { expect, it } from 'vitest';
import type { AgentBackgroundTask } from '@orchardworks/agent-remote-protocol';
import { LocaleContext } from './locale.js';
import { render, rerender } from '../test/setup.js';
import { BackgroundTasksLine } from './BackgroundTasksLine.js';

const now = Date.parse('2026-12-13T12:10:00.000Z');
const task = (id: string, patch: Partial<AgentBackgroundTask> = {}): AgentBackgroundTask => ({ id, kind: 'command', title: `run ${id}`, startedAt: '2026-12-13T12:00:00.000Z', status: 'running', ...patch });

it('is one line counting the running tasks, which opens to each with its command, how long it ran and whether it ended', async () => {
  const tasks = [task('b1'), task('b2', { startedAt: '2026-12-13T12:07:00.000Z' }), task('b0', { status: 'failed', endedAt: '2026-12-13T12:05:00.000Z' })];
  const container = await render(<BackgroundTasksLine tasks={tasks} now={now} />);
  const line = container.querySelector('details.agent-background-line')!;
  expect(container.querySelectorAll('details.agent-background-line')).toHaveLength(1);
  expect(line.open).toBe(false);
  expect(line.querySelector('summary')!.textContent).toBe('2 running in the background');
  await act(async () => line.querySelector('summary')!.click());
  const rows = [...container.querySelectorAll('[data-background-task]')].map(row => row.textContent);
  expect(rows).toEqual(['run b1Command · 10 min · Running', 'run b2Command · 3 min · Running', 'run b0Command · 5 min · Failed']);
});

it('says it in Chinese, and names a task the CLI gave no words for by its kind', async () => {
  const container = await render(<LocaleContext.Provider value="zh"><BackgroundTasksLine tasks={[task('c1', { kind: 'scheduled', title: '' })]} now={now} /></LocaleContext.Provider>);
  expect(container.querySelector('summary')!.textContent).toBe('后台 1 个任务运行中');
  expect(container.querySelector('[data-background-task="c1"]')!.textContent).toBe('定时唤醒10 分钟 · 运行中');
});

it('goes away when the last running task ends', async () => {
  const container = await render(<BackgroundTasksLine tasks={[task('b1')]} now={now} />);
  expect(container.querySelector('.agent-background-line')).not.toBeNull();
  await rerender(container, <BackgroundTasksLine tasks={[task('b1', { status: 'completed', endedAt: '2026-12-13T12:09:00.000Z' })]} now={now} />);
  expect(container.querySelector('.agent-background-line')).toBeNull();
  await rerender(container, <BackgroundTasksLine tasks={undefined} now={now} />);
  expect(container.querySelector('.agent-background-line')).toBeNull();
});

it('shows only live working children and times the current run, independent of the parent', async () => {
  const child = { nativeSessionId: 'child', title: 'Review', status: 'running', observation: 'live', createdAt: '2026-12-13T11:00:00.000Z',
    activeRun: { id: 'next', startedAt: '2026-12-13T12:07:00.000Z' } } as const;
  const container = await render(<BackgroundTasksLine tasks={undefined} childrenInFlight={[child, { ...child, observation: 'saved_history' }]} now={now} />);
  expect(container.querySelector('summary')!.textContent).toBe('1 running in the background');
  expect(container.querySelector('[data-native-child]')!.textContent).toBe('ReviewNative agent · 3 min · Running');
  await rerender(container, <BackgroundTasksLine tasks={undefined} childrenInFlight={[{ ...child, status: 'idle' }]} now={now} />);
  expect(container.querySelector('details')).toBeNull();
});

it('replaces the running count with the last result, and expires it after half an hour', async () => {
  const container = await render(<BackgroundTasksLine showResults tasks={[task('short', { startedAt: new Date(now - 7200).toISOString() })]} now={now} />);
  expect(container.querySelector('.agent-background-facts')?.textContent).toContain('7 s');
  const tasks = [task('short', { status: 'failed', startedAt: new Date(now - 7200).toISOString(), endedAt: new Date(now).toISOString() })];
  await rerender(container, <BackgroundTasksLine showResults tasks={tasks} now={now} />);
  expect(container.querySelector('summary')?.textContent).toBe('Background work · Failed');
  expect(container.querySelector('[data-status="failed"]')?.textContent).toContain('7 s');
  await rerender(container, <BackgroundTasksLine showResults tasks={tasks} now={now + 30 * 60_000} />);
  expect(container.querySelector('summary')).toBeNull();
});
