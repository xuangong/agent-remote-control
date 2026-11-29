import { describe, expect, it } from 'vitest';
import { SUB_GOAL_BLOCKED_TURNS, SUB_GOAL_QUIET_TURNS, SUB_GOAL_TURN_LIMIT, type TaskGoal } from '@orchardworks/agent-remote-protocol';
import { newGoal, reportGoal, settleGoalTurn, type GoalTurn } from './sub-goal.js';

const turn = (patch: Partial<GoalTurn> = {}): GoalTurn => ({ outcome: 'finished', tools: 2, tokens: 1000, usd: 0.1, text: 'Fixed two of four tests.', ...patch });
const loop = (ask: { tokenBudget?: number; costCapUsd?: number } = {}): TaskGoal => newGoal({ objective: 'all tests pass', ...ask }, 'loop', 100);

describe('a goal the Relay keeps (the loop)', () => {
  it('continues after each turn that leaves it active, counting the turn and keeping why it is not met', () => {
    const goal = loop();
    expect(settleGoalTurn(goal, turn(), 200)).toEqual({ continue: true, ended: false });
    expect(goal).toMatchObject({ status: 'active', iterations: 1, tokensUsed: 1000, usdUsed: 0.1, lastReason: 'Fixed two of four tests.', quietTurns: 0, updatedAt: 200 });
  });

  it('is complete when the session says so, and the turn that said it ends the goal', () => {
    const goal = loop();
    expect(reportGoal(goal, 'complete', 'npm test exits 0', 150)).toMatch(/complete/i);
    expect(settleGoalTurn(goal, turn(), 200)).toEqual({ continue: false, ended: true });
    expect(goal).toMatchObject({ status: 'complete', lastReason: 'npm test exits 0', iterations: 1 });
  });

  it('takes a blocked report only after the same blocker is reported in three goal turns in a row (enforced here, the sameness is the session\'s word)', () => {
    const goal = loop();
    for (let n = 1; n < SUB_GOAL_BLOCKED_TURNS; n++) {
      expect(reportGoal(goal, 'blocked', 'the registry is down', 150)).toMatch(new RegExp(`not taken|${n} of ${SUB_GOAL_BLOCKED_TURNS}`));
      expect(settleGoalTurn(goal, turn(), 200 + n)).toEqual({ continue: true, ended: false });
      expect(goal.status).toBe('active');
    }
    reportGoal(goal, 'blocked', 'the registry is down', 300);
    expect(settleGoalTurn(goal, turn(), 301)).toEqual({ continue: false, ended: true });
    expect(goal).toMatchObject({ status: 'blocked', lastReason: 'the registry is down' });
  });

  it('forgets earlier blocked reports when a goal turn reports none', () => {
    const goal = loop();
    reportGoal(goal, 'blocked', 'a', 1); settleGoalTurn(goal, turn(), 2);
    reportGoal(goal, 'blocked', 'a', 3); settleGoalTurn(goal, turn(), 4);
    settleGoalTurn(goal, turn(), 5);
    expect(goal.blockedTurns).toBe(0);
    reportGoal(goal, 'blocked', 'a', 6);
    expect(settleGoalTurn(goal, turn(), 7)).toEqual({ continue: true, ended: false });
  });

  it('stops as blocked after turns in a row that used no tool, and a turn that used one starts the count again', () => {
    const goal = loop();
    for (let n = 1; n < SUB_GOAL_QUIET_TURNS; n++) expect(settleGoalTurn(goal, turn({ tools: 0 }), n)).toEqual({ continue: true, ended: false });
    settleGoalTurn(goal, turn({ tools: 1 }), 10);
    expect(goal.quietTurns).toBe(0);
    for (let n = 1; n < SUB_GOAL_QUIET_TURNS; n++) settleGoalTurn(goal, turn({ tools: 0 }), 20 + n);
    expect(settleGoalTurn(goal, turn({ tools: 0 }), 30)).toEqual({ continue: false, ended: true });
    expect(goal).toMatchObject({ status: 'blocked', lastReason: expect.stringContaining('no tool') });
  });

  it('stops when its own token budget or cost cap is used, and keeps the figures', () => {
    const tokens = loop({ tokenBudget: 1500 });
    expect(settleGoalTurn(tokens, turn(), 1).continue).toBe(true);
    expect(settleGoalTurn(tokens, turn(), 2)).toEqual({ continue: false, ended: true });
    expect(tokens).toMatchObject({ status: 'budget_limited', tokensUsed: 2000, lastReason: expect.stringContaining('token budget') });
    const money = loop({ costCapUsd: 0.15 });
    settleGoalTurn(money, turn(), 1);
    expect(settleGoalTurn(money, turn(), 2)).toEqual({ continue: false, ended: true });
    expect(money).toMatchObject({ status: 'budget_limited', lastReason: expect.stringContaining('cost cap') });
  });

  it('stops for the account\'s unattended budget and for the provider\'s usage window, as the Relay found them', () => {
    const budget = loop();
    expect(settleGoalTurn(budget, turn({ halt: { status: 'budget_limited', reason: 'the account\'s unattended budget is used' } }), 1)).toEqual({ continue: false, ended: true });
    expect(budget).toMatchObject({ status: 'budget_limited', lastReason: 'the account\'s unattended budget is used' });
    const window = loop();
    settleGoalTurn(window, turn({ halt: { status: 'usage_limited', reason: 'the provider\'s usage window is used' } }), 1);
    expect(window.status).toBe('usage_limited');
  });

  it('stops as blocked on a failed turn, pauses on an interrupted one, and ends at the turn limit', () => {
    const failed = loop();
    expect(settleGoalTurn(failed, turn({ outcome: 'failed', text: 'rate limited' }), 1)).toEqual({ continue: false, ended: true });
    expect(failed).toMatchObject({ status: 'blocked', lastReason: expect.stringContaining('rate limited') });
    const interrupted = loop();
    expect(settleGoalTurn(interrupted, turn({ outcome: 'interrupted' }), 1)).toEqual({ continue: false, ended: false });
    expect(interrupted).toMatchObject({ status: 'paused', want: 'paused' });
    const long = loop();
    long.iterations = SUB_GOAL_TURN_LIMIT - 1;
    expect(settleGoalTurn(long, turn(), 1)).toEqual({ continue: false, ended: true });
    expect(long).toMatchObject({ status: 'budget_limited', lastReason: expect.stringContaining('turn limit') });
  });

  it('does not continue while paused, and counts nothing it did not work', () => {
    const goal = loop();
    goal.status = 'paused'; goal.want = 'paused';
    expect(settleGoalTurn(goal, turn(), 1)).toEqual({ continue: false, ended: false });
    expect(goal.iterations).toBe(0);
  });

  it('refuses a report from a goal that is not active, and from a CLI that keeps the goal itself', () => {
    const paused = loop(); paused.status = 'paused';
    expect(() => reportGoal(paused, 'complete', 'x', 1)).toThrow('not active');
    const native = newGoal({ objective: 'x' }, 'native', 1);
    expect(() => reportGoal(native, 'complete', 'x', 1)).toThrow('keeps the goal itself');
  });
});

describe('a goal the CLI keeps (native)', () => {
  it('mirrors what the CLI reports at the end of each turn and continues while the CLI says active', () => {
    const goal = newGoal({ objective: 'all tests pass', tokenBudget: 9000 }, 'native', 100);
    expect(settleGoalTurn(goal, turn({ native: { status: 'active', iterations: 2, tokensUsed: 2500, lastReason: 'two fail' } }), 200)).toEqual({ continue: true, ended: false });
    expect(goal).toMatchObject({ status: 'active', iterations: 2, tokensUsed: 2500, lastReason: 'two fail', usdUsed: 0.1 });
    expect(settleGoalTurn(goal, turn({ native: { status: 'complete', iterations: 3, tokensUsed: 3000 } }), 300)).toEqual({ continue: false, ended: true });
    expect(goal.status).toBe('complete');
  });

  it('is paused for the CLI when a limit of the account or its own cap is reached, so it stops working', () => {
    const goal = newGoal({ objective: 'x', costCapUsd: 0.15 }, 'native', 1);
    settleGoalTurn(goal, turn({ native: { status: 'active' } }), 2);
    expect(settleGoalTurn(goal, turn({ native: { status: 'active' } }), 3)).toEqual({ continue: false, ended: true });
    expect(goal).toMatchObject({ status: 'budget_limited', want: 'paused' });
    const window = newGoal({ objective: 'x' }, 'native', 1);
    settleGoalTurn(window, turn({ native: { status: 'active' }, halt: { status: 'usage_limited', reason: 'window' } }), 2);
    expect(window).toMatchObject({ status: 'usage_limited', want: 'paused' });
  });

  it('keeps what it knows when the CLI reports no goal at the end of a turn', () => {
    const goal = newGoal({ objective: 'x' }, 'native', 1);
    expect(settleGoalTurn(goal, turn(), 2)).toEqual({ continue: false, ended: false });
    expect(goal.status).toBe('active');
  });
});
