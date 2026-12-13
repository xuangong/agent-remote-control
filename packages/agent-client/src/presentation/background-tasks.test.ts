import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { AgentBackgroundTask } from '@orchardworks/agent-remote-protocol';
import { backgroundTaskLine } from './background-tasks.js';

const fixture = JSON.parse(readFileSync(new URL('../../../agent-remote-protocol/src/fixtures/background-tasks.v1.json', import.meta.url), 'utf8')) as {
  valid: Array<{ backgroundTasks: AgentBackgroundTask[] }>;
  line: { now: string; running: number; rows: Array<{ id: string; running: boolean; minutes: number }> };
};
const reported = fixture.valid[1]!.backgroundTasks;
const now = Date.parse(fixture.line.now);

describe('backgroundTaskLine', () => {
  it('counts the running tasks of the shared fixture and lists them, then the ones that ended in the last half hour, with how long each ran', () => {
    const line = backgroundTaskLine(reported, now)!;
    expect(line.running).toBe(fixture.line.running);
    expect(line.rows.map(({ id, running, minutes }) => ({ id, running, minutes }))).toEqual(fixture.line.rows);
  });

  it('is absent when nothing runs, even with tasks that ended recently', () => {
    expect(backgroundTaskLine(undefined, now)).toBeUndefined();
    expect(backgroundTaskLine([], now)).toBeUndefined();
    expect(backgroundTaskLine(reported.filter(task => task.status !== 'running'), now)).toBeUndefined();
  });

  it('shows a task that has run less than a minute as 0 minutes, and keeps the kind and the words the CLI gave', () => {
    const line = backgroundTaskLine([{ id: 'b1', kind: 'command', title: 'pnpm build', startedAt: fixture.line.now, status: 'running' }], now + 30_000)!;
    expect(line.rows).toEqual([{ id: 'b1', kind: 'command', title: 'pnpm build', status: 'running', running: true, minutes: 0 }]);
  });
});
