import { describe, expect, it } from 'vitest';
import { MISSING_MAIN_REPORT, type Routine, type RoutineRun } from '@orchardworks/agent-remote-protocol';
import { translator } from './messages.js';
import { costWords, nextRunWords, runWords, scheduleWords, weekdayName } from './routine-words.js';

const en = translator('en'), zh = translator('zh');
const routine = (extra: Partial<Routine> = {}): Routine => ({ id: 'r', name: 'Check', schedule: { kind: 'every', minutes: 15 }, by: 'person', anchor: 0, runCount: 0, runs: [], ...extra });

describe('a schedule in words', () => {
  it('names each form in English and Chinese', () => {
    expect(scheduleWords({ kind: 'quiet', minutes: 30 }, 'UTC', 'en', en)).toBe('After 30 min of quiet');
    expect(scheduleWords({ kind: 'every', minutes: 15 }, 'UTC', 'en', en)).toBe('Every 15 min');
    expect(scheduleWords({ kind: 'every', minutes: 120 }, 'UTC', 'en', en)).toBe('Every 2 h');
    expect(scheduleWords({ kind: 'daily', time: '08:30' }, 'UTC', 'en', en)).toBe('Every day at 08:30');
    expect(scheduleWords({ kind: 'weekdays', days: [5, 1, 2, 3, 4], time: '09:00' }, 'UTC', 'en', en)).toBe('Weekdays at 09:00');
    expect(scheduleWords({ kind: 'weekdays', days: [1, 3], time: '09:00' }, 'UTC', 'en', en)).toBe('Mon, Wed at 09:00');
    expect(scheduleWords({ kind: 'weekdays', days: [1, 3], time: '09:00' }, 'UTC', 'zh', zh)).toBe('周一, 周三 09:00');
    expect(scheduleWords({ kind: 'daily', time: '08:30' }, 'UTC', 'zh', zh)).toBe('每天 08:30');
    expect(scheduleWords({ kind: 'once', at: Date.parse('2026-12-04T09:00:00Z') }, 'Asia/Tokyo', 'en', en)).toContain('Dec 4, 2026');
    expect(scheduleWords({ kind: 'event' }, 'UTC', 'en', en)).toBe('When its webhook is called');
    expect(weekdayName(7, 'en')).toBe('Sun');
  });
});

describe('the next run and the runs in words', () => {
  const now = Date.parse('2026-11-30T10:00:00Z');
  it('shows the time in the person\'s zone, with the day when it is not today, and why there is none when there is none', () => {
    expect(nextRunWords(routine({ dueAt: Date.parse('2026-11-30T10:15:00Z') }), now, 'UTC', 'en', en)).toBe('Next: 10:15');
    expect(nextRunWords(routine({ dueAt: Date.parse('2026-12-01T00:30:00Z') }), now, 'Asia/Tokyo', 'en', en)).toMatch(/^Next: \w+ 09:30$/);
    expect(nextRunWords(routine({ paused: true, dueAt: now }), now, 'UTC', 'en', en)).toBe('Paused');
    expect(nextRunWords(routine({ finished: true }), now, 'UTC', 'en', en)).toBe('Finished');
    expect(nextRunWords(routine({ schedule: { kind: 'event' } }), now, 'UTC', 'en', en)).toBe('Waits for an event');
    expect(nextRunWords(routine({ dueAt: now }), now, 'UTC', 'en', en, 'budget')).toBe('Over budget until the period ends');
    expect(nextRunWords(routine({ dueAt: now }), now, 'UTC', 'en', en, 'provider_limit')).toBe('Waiting for the provider\'s usage limit');
  });
  it('says how a run went, what was skipped and why, how many missed runs it stands for, and what it cost', () => {
    const run = (extra: Partial<RoutineRun>): RoutineRun => ({ n: 3, trigger: 'schedule', dueAt: Date.parse('2026-11-30T10:00:00Z'), state: 'done', ...extra });
    const alone = { turns: 0, tokens: 0, usd: 0 };
    expect(runWords(run({ usd: 0.0421, followOn: alone }), 'UTC', 'en', en)).toBe('Run 3 · Mon 10:00 · done · ≈ $0.042');
    // A run settled before the split never reads as one run's cost: run 6 of a summary routine recorded its chain as its own figures.
    const before = Date.UTC(2026, 11, 10, 22, 1);
    expect(runWords(run({ endedAt: before, tokens: 104_556_644, usd: 100.53, followOn: { turns: 10, tokens: 10_005_877, usd: 10.9 } }), 'UTC', 'en', en)).toBe('Run 3 · Mon 10:00 · done · whole chain ≈ $111');
    expect(runWords(run({ endedAt: before, tokens: 19_797_692, usd: 18.84 }), 'UTC', 'zh', zh)).toContain('整条链 ≈ $19');
    // An empty follow-on figure adds nothing to the line.
    expect(runWords(run({ usd: 0.0421 }), 'UTC', 'en', en)).toBe('Run 3 · Mon 10:00 · done · ≈ $0.042');
    expect(runWords(run({ state: 'skipped', reason: 'budget' }), 'UTC', 'en', en)).toBe('Run 3 · Mon 10:00 · skipped: over budget');
    expect(runWords(run({ state: 'skipped', reason: 'provider limit' }), 'UTC', 'en', en)).toContain('provider usage limit');
    expect(runWords(run({ trigger: 'test', missed: 2, state: 'running' }), 'UTC', 'en', en)).toBe('Run 3 · Mon 10:00 · working · test · 2 missed runs included');
    expect(costWords(18, 'en')).toBe('≈ $18');
    expect(costWords(0.5, 'en')).toBe('≈ $0.50');
    expect(costWords(0, 'en')).toBe('≈ $0.00');
  });
  it('names what a work run did, in both languages, and its cost', () => {
    const run = (extra: Partial<RoutineRun>): RoutineRun => ({ n: 4, trigger: 'schedule', dueAt: Date.parse('2026-11-30T10:00:00Z'), state: 'done', ...extra });
    expect(runWords(run({ state: 'skipped', outcome: 'skipped', reason: 'no signal' }), 'UTC', 'en', en)).toBe('Run 4 · Mon 10:00 · skipped: nothing to look at');
    expect(runWords(run({ outcome: 'triage', usd: 0.0021, followOn: { turns: 0, tokens: 0, usd: 0 } }), 'UTC', 'en', en)).toBe('Run 4 · Mon 10:00 · checked, nothing needed · ≈ $0.002');
    expect(runWords(run({ outcome: 'woke', state: 'running' }), 'UTC', 'en', en)).toBe('Run 4 · Mon 10:00 · woke the bot · working');
    expect(runWords(run({ outcome: 'woke', usd: 0.5 }), 'UTC', 'zh', zh)).toContain('已唤醒机器人');
    // What the wake led to is its own figure beside the run's own cost.
    expect(runWords(run({ outcome: 'woke', usd: 0.0021, followOn: { turns: 20, tokens: 21_500_000, usd: 22.76 } }), 'UTC', 'en', en)).toBe('Run 4 · Mon 10:00 · woke the bot · ≈ $0.002 · follow-on work ≈ $23');
    expect(runWords(run({ outcome: 'woke', usd: 0.0021, followOn: { turns: 20, tokens: 21_500_000, usd: 22.76 } }), 'UTC', 'zh', zh)).toContain('后续工作 ≈ $23');
    expect(runWords(run({ state: 'skipped', outcome: 'skipped', reason: 'no signal' }), 'UTC', 'zh', zh)).toContain('没有需要查看的变化');
  });
  it('says why a run cost nothing: held for the next wake, silent, past its daily cap, or no cheap model (W31–W34)', () => {
    const run = (extra: Partial<RoutineRun>): RoutineRun => ({ n: 4, trigger: 'schedule', dueAt: Date.parse('2026-11-30T10:00:00Z'), state: 'skipped', ...extra });
    expect(runWords(run({ reason: 'held for the next wake' }), 'UTC', 'en', en)).toBe('Run 4 · Mon 10:00 · skipped: held to go with the next wake');
    expect(runWords(run({ reason: 'daily cap' }), 'UTC', 'en', en)).toBe('Run 4 · Mon 10:00 · skipped: daily ≈$ cap reached');
    expect(runWords(run({ reason: 'no cheap model (no priced model)' }), 'UTC', 'en', en)).toBe('Run 4 · Mon 10:00 · skipped: no cheap model (no priced model)');
    expect(runWords(run({ state: 'done', reason: 'silent: nothing for the bot' }), 'UTC', 'zh', zh)).toBe('第 4 次 · 周一10:00 · 没有新情况，没有唤醒机器人');
    expect(runWords(run({ reason: 'daily cap' }), 'UTC', 'zh', zh)).toContain('已达每日 ≈$ 上限');
  });
});

it('names the unresolved chain and tells the owner how to check it without repeating input', () => {
  const run: RoutineRun = { n: 1, dueAt: 1, trigger: 'schedule', state: 'running', reason: MISSING_MAIN_REPORT, chain: 'c_0123456789abcdef' };
  expect(runWords(run, 'UTC', 'zh', zh)).toContain('链 c_0123456789abcdef 缺少结束报告');
  expect(runWords(run, 'UTC', 'zh', zh)).toContain('不要重发');
  expect(runWords(run, 'UTC', 'en', en)).toContain('open the original session without resending');
  expect(runWords(run, 'UTC', 'en', en)).not.toContain('working');
  expect(runWords({ ...run, state: 'done' }, 'UTC', 'en', en)).not.toContain('Missing turn report');
});
