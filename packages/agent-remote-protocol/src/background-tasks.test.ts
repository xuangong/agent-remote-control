import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { Value } from '@sinclair/typebox/value';
import { AgentRuntimeInfo } from './index.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/background-tasks.v1.json', import.meta.url), 'utf8')) as {
  runtime: Record<string, unknown>; valid: Array<Record<string, unknown>>; invalid: Array<Record<string, unknown>>;
};

it('carries the background work a CLI reports in the runtime info, and none at all is valid', () => {
  expect(Value.Check(AgentRuntimeInfo, fixture.runtime)).toBe(true);
  for (const patch of fixture.valid) expect(Value.Check(AgentRuntimeInfo, { ...fixture.runtime, ...patch })).toBe(true);
});

it('rejects an empty id, a subagent, a native status, a task without its start and native fields', () => {
  for (const patch of fixture.invalid) expect(Value.Check(AgentRuntimeInfo, { ...fixture.runtime, ...patch })).toBe(false);
});

it('keeps at most 50 tasks', () => {
  const task = (index: number) => ({ id: `b${index}`, kind: 'command', title: 'x', startedAt: '2026-12-13T12:00:00.000Z', status: 'completed' });
  expect(Value.Check(AgentRuntimeInfo, { ...fixture.runtime, backgroundTasks: Array.from({ length: 50 }, (_, index) => task(index)) })).toBe(true);
  expect(Value.Check(AgentRuntimeInfo, { ...fixture.runtime, backgroundTasks: Array.from({ length: 51 }, (_, index) => task(index)) })).toBe(false);
});
