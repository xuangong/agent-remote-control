/**
 * The goal a bot sets on one of its sub-sessions: what ends it and what keeps it going. A CLI that keeps a goal a program may set (Codex)
 * holds it natively and works toward it by itself; the Relay asks for it, counts each turn as unattended work and mirrors where the CLI
 * says it stands. Any other agent gets the loop modeled on it: after each turn that leaves the goal active the Relay sends one framed
 * input that continues it. The loop stops when the session reports the goal met, when it reports the same blocker in
 * `SUB_GOAL_BLOCKED_TURNS` goal turns in a row (enforced here by counting; that the blocker is the same is the session's word), after
 * `SUB_GOAL_QUIET_TURNS` goal turns in a row that called no tool, when the goal's own token budget or cost cap is used, when the
 * account's unattended budget or the provider's usage window stops unattended work (found by the caller), when a turn fails, and after
 * `SUB_GOAL_TURN_LIMIT` turns. The functions change the goal they are given and are pure otherwise.
 */
import { SUB_GOAL_BLOCKED_TURNS, SUB_GOAL_QUIET_TURNS, SUB_GOAL_REASON_LIMIT, SUB_GOAL_TURN_LIMIT, type TaskGoal, type TaskGoalAsk, type TaskGoalReport, type TaskOutcome } from '@orchardworks/agent-remote-protocol';

/** The agents whose CLI keeps a goal a program may set; every other agent gets the loop. */
export const keepsGoalNatively = (providerId: string): boolean => providerId === 'codex';

/** What one finished turn of a sub-session with a goal used and did. */
export interface GoalTurn {
  outcome: TaskOutcome;
  /** Tool calls the turn made; unknown (a Controller that does not count them) counts as progress. */
  tools?: number;
  tokens: number;
  usd: number;
  /** The final text of the turn. */
  text?: string;
  /** Where the CLI's own goal stands at the end of the turn, for a native goal. */
  native?: TaskGoalReport;
  /** The Relay found unattended work stopped: the account's budget, or the provider's usage window. */
  halt?: { status: 'budget_limited' | 'usage_limited'; reason: string };
}
const fail = (message: string): never => { throw new Error(message); };
const clip = (text: string, limit = SUB_GOAL_REASON_LIMIT) => { const line = text.replace(/\s+/g, ' ').trim(); return line.length > limit ? `${line.slice(0, limit - 1)}…` : line; };

export function newGoal(ask: TaskGoalAsk, mechanism: TaskGoal['mechanism'], now: number): TaskGoal {
  return { objective: ask.objective.trim(), mechanism, status: 'active', want: 'active', iterations: 0, tokensUsed: 0, usdUsed: 0,
    ...(ask.tokenBudget !== undefined ? { tokenBudget: ask.tokenBudget } : {}), ...(ask.costCapUsd !== undefined ? { costCapUsd: ask.costCapUsd } : {}),
    quietTurns: 0, blockedTurns: 0, startedAt: now, updatedAt: now };
}

/** The session's own report on a goal it works toward (`update_goal`); the answer is what the model reads. */
export function reportGoal(goal: TaskGoal, status: 'complete' | 'blocked', reason: string, now: number): string {
  if (goal.mechanism === 'native') fail('This agent keeps the goal itself: it ends it with its own goal tools.');
  if (goal.status !== 'active') fail(`The goal is not active (${goal.status.replace('_', ' ')}).`);
  goal.updatedAt = now;
  if (status === 'complete') { goal.status = 'complete'; goal.lastReason = clip(reason); return 'Recorded: the goal is complete. Finish the turn with your report.'; }
  goal.blockedNow = clip(reason);
  const next = goal.blockedTurns + 1;
  return next >= SUB_GOAL_BLOCKED_TURNS ? 'Recorded: blocked. The goal stops at the end of this turn.'
    : `Not taken yet: a blocker is accepted when it stops you in ${SUB_GOAL_BLOCKED_TURNS} goal turns in a row (this is ${next} of ${SUB_GOAL_BLOCKED_TURNS}). Try another way; if the same blocker remains, report it again in the next turn.`;
}

function stop(goal: TaskGoal, status: TaskGoal['status'], reason: string): { continue: false; ended: true } {
  goal.status = status; goal.lastReason = clip(reason);
  if (goal.mechanism === 'native' && status !== 'complete') goal.want = 'paused';
  return { continue: false, ended: true };
}

/**
 * A turn of the sub-session ended: counts it and decides whether the goal goes on. continue: send the next goal turn (loop) or let the CLI
 * go on (native); ended: the goal reached a final state, so its owner is told now.
 */
export function settleGoalTurn(goal: TaskGoal, turn: GoalTurn, now: number): { continue: boolean; ended: boolean } {
  goal.updatedAt = now;
  if (goal.status === 'complete' && goal.mechanism === 'loop') { count(goal, turn); return { continue: false, ended: true }; }
  if (goal.status !== 'active') return { continue: false, ended: false };
  count(goal, turn);
  if (goal.mechanism === 'native') {
    if (!turn.native) return { continue: false, ended: false };
    const reported = turn.native;
    goal.status = reported.status; goal.iterations = reported.iterations ?? goal.iterations; goal.tokensUsed = reported.tokensUsed ?? goal.tokensUsed;
    if (reported.lastReason) goal.lastReason = reported.lastReason;
    if (reported.status === 'active') goal.want = 'active';
    if (turn.halt && reported.status === 'active') return stop(goal, turn.halt.status, turn.halt.reason);
    if (reported.status === 'active' && goal.costCapUsd !== undefined && goal.usdUsed >= goal.costCapUsd) return stop(goal, 'budget_limited', `The goal's cost cap of $${goal.costCapUsd} is used.`);
    if (reported.status === 'active') return { continue: true, ended: false };
    if (reported.status === 'paused') { goal.want = 'paused'; return { continue: false, ended: false }; }
    return { continue: false, ended: true };
  }
  if (turn.outcome === 'interrupted') { goal.status = 'paused'; goal.want = 'paused'; goal.lastReason = 'The turn was interrupted.'; return { continue: false, ended: false }; }
  if (turn.outcome === 'failed') return stop(goal, 'blocked', `A turn failed: ${turn.text ? clip(turn.text, 300) : 'no message'}.`);
  if (goal.blockedNow) {
    goal.blockedTurns++;
    const blocker = goal.blockedNow; delete goal.blockedNow;
    if (goal.blockedTurns >= SUB_GOAL_BLOCKED_TURNS) return stop(goal, 'blocked', blocker);
    goal.lastReason = blocker;
  } else { goal.blockedTurns = 0; if (turn.text) goal.lastReason = clip(turn.text, 300); }
  goal.quietTurns = turn.tools === 0 ? goal.quietTurns + 1 : 0;
  if (goal.quietTurns >= SUB_GOAL_QUIET_TURNS) return stop(goal, 'blocked', `No progress: ${SUB_GOAL_QUIET_TURNS} goal turns in a row called no tool.`);
  if (turn.halt) return stop(goal, turn.halt.status, turn.halt.reason);
  if (goal.tokenBudget !== undefined && goal.tokensUsed >= goal.tokenBudget) return stop(goal, 'budget_limited', `The goal's token budget of ${goal.tokenBudget} is used.`);
  if (goal.costCapUsd !== undefined && goal.usdUsed >= goal.costCapUsd) return stop(goal, 'budget_limited', `The goal's cost cap of $${goal.costCapUsd} is used.`);
  if (goal.iterations >= SUB_GOAL_TURN_LIMIT) return stop(goal, 'budget_limited', `The goal reached its turn limit of ${SUB_GOAL_TURN_LIMIT}.`);
  return { continue: true, ended: false };
}
function count(goal: TaskGoal, turn: GoalTurn): void {
  goal.tokensUsed += turn.tokens; goal.usdUsed += turn.usd;
  if (goal.mechanism === 'loop') goal.iterations++;
}
