// E24, a bot's goal on its own sub-session: the real page, Relay and Controller, with scripted sessions that take tools. The bot starts a sub-session
// with a goal; the agent has no goal of its own, so the Relay's loop sends one framed turn after another, the page of the sub-session pins the goal,
// the bot reads it in get_sub_session_status, and the sub-session's update_goal ends it, so the bot hears once. The same goal on a Codex sub-session is
// asked of the CLI itself and mirrored back from what the CLI reports at the end of a turn.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools as hasToolsOf, inputs as inputsOf, team as teamOf } from './bot-team.js';
import { launchBrowser, openPage, openPageIn } from './browser.js';
import { goalLine } from './page.js';

type Status = { sub_sessions: Array<{ name: string; lifecycle: string; goal?: { objective: string; status: string; iterations: number; last_reason?: string; mechanism: string } }> };
const OBJECTIVE = 'every test in this folder passes';
const worker = (stack: Stack) => stack.provider.known().find(id => id.includes('-new-'))!;
const statusOf = async (stack: Stack) => (await stack.provider.useTool('chief', 'get_sub_session_status', {}) as Status).sub_sessions[0]!;
const history = [{ role: 'user' as const, text: 'Hello.' }, { role: 'assistant' as const, text: 'Hi.' }];
const sessions = { chief: { title: 'Chief', history }, tracker: { title: 'Tracker', history } };

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  // A goal turn works with a tool; the third is slow, so the flow reports the goal met while it runs.
  stack = await startStack({ teams: true, tools: true, goals: true, sessions,
    turns: text => text.includes('Goal turn 3') ? [{ tool: 'Bash', input: 'npm test', output: 'all pass', ms: 4000 }, { reply: 'All four tests pass now.' }]
      : /Goal turn|Make all tests/.test(text) ? [{ tool: 'Bash', input: 'npm test', output: '2 failing' }, { reply: 'Fixed some; two tests still fail.' }] : undefined });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

it('E24: a goal on an agent without a goal of its own runs turn after turn, shows on the page and to the bot, and ends when the sub-session reports it met', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('chief'));
  await teamOf(stack, context);
  await hasToolsOf(stack, 'chief');
  const created = await stack.provider.useTool('chief', 'create_sub_session', { name: 'Fix tests', prompt: 'Make all tests in this folder pass.', goal: { objective: OBJECTIVE } }) as { sub_session_id: string };
  expect(created.sub_session_id).toMatch(/^s_/);
  // After each turn that leaves the goal active the Relay sends one framed turn; the bot hears nothing meanwhile.
  await expect.poll(() => worker(stack) && stack.provider.session(worker(stack))?.sent.some(text => text.includes('Goal turn 3')), { timeout: 60_000 }).toBe(true);
  const goalTurns = () => stack.provider.session(worker(stack))!.sent.filter(text => text.includes('Goal turn'));
  expect(goalTurns().length).toBe(2);
  expect(inputsOf(stack, 'chief').filter(input => input.kind === 'done')).toEqual([]);
  // The bot reads where the goal stands.
  const midway = await statusOf(stack);
  expect(midway.goal).toMatchObject({ objective: OBJECTIVE, status: 'active', mechanism: 'loop', last_reason: 'Fixed some; two tests still fail.' });
  expect(midway.goal!.iterations).toBeGreaterThanOrEqual(2);
  // The sub-session's own page pins it like a goal the CLI keeps.
  const own = await openPageIn(context, stack.sessionUrl(worker(stack)));
  await expect.poll(() => goalLine(own.page).textContent(), { timeout: 45_000 }).toContain(OBJECTIVE);
  expect(await goalLine(own.page).textContent()).toContain('Working toward it');
  // A sub-session sets no goal of its own, and ends the one it has with update_goal.
  await expect(stack.provider.useTool(worker(stack), 'set_sub_session_goal', { sub_session_id: 'x', objective: 'y' })).rejects.toThrow('no tool');
  await stack.provider.useTool(worker(stack), 'update_goal', { status: 'complete', reason: 'npm test exits 0' });
  await expect.poll(async () => (await statusOf(stack)).goal?.status, { timeout: 60_000 }).toBe('complete');
  await expect.poll(() => inputsOf(stack, 'chief').filter(input => input.kind === 'done').length, { timeout: 30_000 }).toBe(1);
  expect(inputsOf(stack, 'chief').find(input => input.kind === 'done')).toMatchObject({ body: expect.stringContaining('Goal complete: npm test exits 0') });
  // No turn follows a goal that is met (the first turn came with the brief, the next two as goal turns).
  expect(goalTurns().length).toBe(2);
  await expect.poll(() => goalLine(own.page).textContent(), { timeout: 45_000 }).toContain('Done');
  await own.page.close();
  await context.close();
}, 180_000);

it('E24: only the bot\'s main session sets goals, and only on its own sub-sessions', async () => {
  await expect(stack.provider.useTool('chief', 'set_sub_session_goal', { sub_session_id: 'Nobody\'s', objective: OBJECTIVE })).rejects.toThrow('None of your sub-sessions');
});

it('E24: on a Codex sub-session the goal is asked of the CLI itself, which works toward it; the bot reads what the CLI reports and hears when it ends', async () => {
  const codex = await startStack({ providerId: 'codex', teams: true, tools: true, goals: true, nativeGoals: true, sessions,
    turns: text => /Make all tests|More work/.test(text) ? [{ tool: 'Bash', input: 'npm test', output: '2 failing', ms: 3000 }, { reply: 'Two tests still fail.' }] : undefined });
  const { context } = await openPage(browser, codex.sessionUrl('chief'));
  try {
    await teamOf(codex, context);
    await hasToolsOf(codex, 'chief');
    await codex.provider.useTool('chief', 'create_sub_session', { name: 'Fix tests', prompt: 'Make all tests in this folder pass.', goal: { objective: OBJECTIVE, token_budget: 90_000 } });
    const id = () => worker(codex);
    // The Controller asks the CLI for the goal, with an automatic origin and the budget; the CLI keeps it.
    await expect.poll(async () => (await codex.provider.session(id())?.runtimeInfo())?.goal, { timeout: 30_000 }).toMatchObject({ objective: OBJECTIVE, status: 'active', tokenBudget: 90_000 });
    codex.provider.goal(id(), { iterations: 2, tokensUsed: 3000, lastReason: 'two tests fail' });
    // The turn ends with the goal still active: the CLI goes on by itself, and the bot hears nothing yet.
    await expect.poll(async () => ((await codex.provider.useTool('chief', 'get_sub_session_status', {})) as Status).sub_sessions[0]?.goal?.iterations, { timeout: 45_000 }).toBe(2);
    const status = (await codex.provider.useTool('chief', 'get_sub_session_status', {}) as Status).sub_sessions[0]!;
    expect(status.goal).toMatchObject({ mechanism: 'native', status: 'active', last_reason: 'two tests fail' });
    expect(inputsOf(codex, 'chief').filter(input => input.kind === 'done')).toEqual([]);
    expect(codex.provider.session(id())!.sent.filter(text => text.includes('Goal turn'))).toEqual([]);
    // The CLI finishes the goal; the next turn end tells the bot once.
    codex.provider.goal(id(), { status: 'complete', iterations: 3, lastReason: 'all pass' });
    await codex.provider.useTool('chief', 'send_to_sub_session', { sub_session_id: 'Fix tests', message: 'More work: confirm.', title: 'Confirm' });
    await expect.poll(() => inputsOf(codex, 'chief').filter(input => input.kind === 'done').length, { timeout: 45_000 }).toBe(1);
    expect(inputsOf(codex, 'chief').find(input => input.kind === 'done')).toMatchObject({ body: expect.stringContaining('Goal complete: all pass') });
  } finally { await context.close(); await codex.close(); }
}, 180_000);
