import { describe, expect, it } from 'vitest';
import { createStages, failedStage } from './stages.js';

const clock = () => { let t = 1000; return { now: () => t, advance: (ms: number) => { t += ms; } }; };

describe('stages', () => {
  it('records the start, duration and outcome of each stage, and returns what the work returned (S1)', async () => {
    const c = clock(); const stages = createStages(c.now);
    await expect(stages.run('close', async () => { c.advance(40); return 'closed'; })).resolves.toBe('closed');
    await stages.run('start', () => { c.advance(250); });
    expect(stages.records()).toEqual([
      { name: 'close', startedAtMs: 0, durationMs: 40, outcome: 'ok' },
      { name: 'start', startedAtMs: 40, durationMs: 250, outcome: 'ok' },
    ]);
  });
  it('rethrows the error and marks timeouts apart from failures (S2)', async () => {
    const c = clock(); const stages = createStages(c.now);
    const timeout = Object.assign(new Error('late'), { code: 'native_unresponsive' });
    await expect(stages.run('start', () => { c.advance(15_000); throw timeout; })).rejects.toBe(timeout);
    await expect(stages.run('register', async () => { throw new Error('refused'); })).rejects.toThrow('refused');
    expect(stages.records().map(stage => stage.outcome)).toEqual(['timeout', 'failed']);
  });
  it('reads a stage that has not ended as pending with the time it has run (S2)', async () => {
    const c = clock(); const stages = createStages(c.now);
    let release!: () => void;
    const running = stages.run('start', () => new Promise<void>(resolve => { release = resolve; }));
    c.advance(900);
    expect(stages.records()).toEqual([{ name: 'start', startedAtMs: 0, durationMs: 900, outcome: 'pending' }]);
    expect(stages.running()).toBe('start');
    release(); await running;
    expect(stages.running()).toBeUndefined();
  });
  it('remembers a failure against the innermost stage it passed through (S3, S4)', async () => {
    const stages = createStages(() => 0);
    const error = new Error('spawn');
    await expect(stages.run('open', () => stages.run('start', () => { throw error; }))).rejects.toBe(error);
    expect(failedStage(error)).toBe('start');
    expect(stages.records().map(stage => [stage.name, stage.outcome])).toEqual([['open', 'failed'], ['start', 'failed']]);
    expect(failedStage(new Error('other'))).toBeUndefined();
    expect(failedStage('text')).toBeUndefined();
  });
  it('keeps at most 24 stages and still runs the rest (S5)', async () => {
    const stages = createStages(() => 0);
    for (let index = 0; index < 30; index++) await stages.run(`s${index}`, () => undefined);
    expect(stages.records()).toHaveLength(24);
  });
});
