import { describe, expect, it } from 'vitest';
import { eventWakeText, isRoutine, isRoutineSchedule, isTeamHostCall, parseTaskInputs } from './index.js';

// Event routines by source (coordination gaps design 6): the schedule's fields, the sealed signing secret, and the line a waking run sends.
describe('an event routine on the wire', () => {
  it('names its source and, for GitHub, the events and filters, and nothing else', () => {
    expect(isRoutineSchedule({ kind: 'event' })).toBe(true);
    expect(isRoutineSchedule({ kind: 'event', signed: true })).toBe(true);
    expect(isRoutineSchedule({ kind: 'event', source: 'github', on: ['push', 'workflow_run'], branches: ['main', 'release/*'], workflows: ['CI'], conclusions: ['failure'] })).toBe(true);
    expect(isRoutineSchedule({ kind: 'event', source: 'gitlab' })).toBe(false);
    expect(isRoutineSchedule({ kind: 'event', on: ['issues'] })).toBe(false);
    expect(isRoutineSchedule({ kind: 'event', conclusions: ['broken'] })).toBe(false);
    expect(isRoutineSchedule({ kind: 'event', branches: Array(11).fill('x') })).toBe(false);
  });
  it('keeps the signing secret only sealed, beside the hash of the address\'s secret', () => {
    const base = { id: 'r', name: 'CI', schedule: { kind: 'event' }, by: 'person', anchor: 0, runCount: 0, runs: [] };
    const sealed = `${'a'.repeat(16)}.${'b'.repeat(43)}.${'c'.repeat(22)}`;
    expect(isRoutine({ ...base, hook: { id: '0123456789ab', hash: '0'.repeat(64), signing: sealed } })).toBe(true);
    expect(isRoutine({ ...base, hook: { id: '0123456789ab', hash: '0'.repeat(64), signing: 'plain-secret' } })).toBe(false);
  });
  it('lets a run wake the bot with a reason and a finding, which the bot reads as the routine\'s line', () => {
    expect(isTeamHostCall({ action: 'wake_main', owner: { providerId: 'claude', nativeSessionId: 's' }, reason: 'Down.', text: 'Roll back.' })).toBe(true);
    expect(isTeamHostCall({ action: 'wake_main', owner: { providerId: 'claude', nativeSessionId: 's' }, reason: 'Down.', text: 'x'.repeat(1001) })).toBe(false);
    const text = eventWakeText({ name: 'CI', run: 3, reason: 'The run failed.', text: '[Routine "x" · run 1]\nRoll back.' });
    expect(parseTaskInputs(text)).toEqual([expect.objectContaining({ kind: 'routine', name: 'CI', detail: 'event run 3 · woke' })]);
    expect(text).toContain('(Routine "x" · run 1]');
  });
});
