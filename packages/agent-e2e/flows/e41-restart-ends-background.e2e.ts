// E41, a Controller restart ends what a sub-session ran (sub-session results R8): the real page, Relay and Controller with scripted sessions that
// count their background work. A bot's sub-session leaves background work running, or waits on an approval in its turn; the Controller stops and
// starts again, which ends that work with the session's runtime; the sub-session is told what ended and resumes, its bot gets the interrupted result,
// and its status stops saying a turn is in flight. A standing bot's own main session is told the same (R9), and its chief hears it from the bot.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools as hasToolsOf, inputs as inputsOf, team as teamOf } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';
import { holdsText, showsText } from './page.js';

const RESTARTED = 'The Controller on this computer restarted', BOT_RESTARTED = '[Controller restarted · ';
let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true, background: true,
    // The told sub-session resumes and finishes; the acceptance starts two background tasks and ends its turn; the deploy waits on an approval.
    turns: text => text.includes(BOT_RESTARTED) ? [{ reply: 'Resumed the nightly soak.' }]
      : text.includes('Run the nightly soak.') ? [{ reply: 'Started the soak and its logger in the background.' }, { background: 2 }]
      : text.includes(RESTARTED) ? [{ reply: text.includes('background tasks') ? 'Resumed: the acceptance is green.' : 'Resumed: deployed.' }]
      : text.includes('Run the scroll acceptance.') ? [{ reply: 'Started the acceptance run and a load logger in the background.' }, { background: 2 }]
      : text.includes('Deploy the preview.') ? [{ approval: 'Deploy the preview', command: 'pnpm deploy:preview' }] : undefined,
    sessions: {
      chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
    } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

type Status = { sub_sessions: Array<{ name: string; turn_in_flight: boolean; last_terminal_turn_status?: string; last_result?: string }> };
const statusOf = async (bot: string, name: string) => (await stack.provider.useTool(bot, 'get_sub_session_status', {}) as Status).sub_sessions.find(sub => sub.name === name);
const workerSent = (worker: string) => stack.provider.session(worker)?.sent ?? [];
const workers = () => stack.provider.known().filter(id => id.includes('-new-'));
/** Starts a sub-session of a bot and waits for its native session, the one created after those that existed. */
async function startSub(bot: string, name: string, prompt: string): Promise<string> {
  const before = workers().length;
  await stack.provider.useTool(bot, 'create_sub_session', { name, prompt });
  await expect.poll(() => workers().length, { timeout: 20_000 }).toBe(before + 1);
  return workers().at(-1)!;
}

it('E41: a sub-session whose background work a Controller restart ended is told to resume, its bot gets the interrupted result, and no turn stays in flight', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('chief'));
  await teamOf(stack, context);
  await showsText(page, 'Chief is ready.');
  await hasToolsOf(stack, 'chief');
  const worker = await startSub('chief', 'Scroll fixes', 'Run the scroll acceptance.');
  // Its turn ended with two background tasks still running: it is held as working, and its bot is told the result follows.
  await expect.poll(() => inputsOf(stack, 'chief').filter(input => input.kind === 'done').map(input => JSON.stringify(input)), { timeout: 30_000 })
    .toEqual([expect.stringContaining('2 background tasks still running')]);
  expect(await statusOf('chief', 'Scroll fixes')).toMatchObject({ turn_in_flight: true });

  await stack.stopController();
  await stack.startController();

  // The session is told what ended and resumes; the bot gets the interrupted result, then the resumed turn's result.
  await expect.poll(() => workerSent(worker).filter(text => text.includes(RESTARTED)), { timeout: 30_000 })
    .toEqual([expect.stringContaining('Your 2 background tasks (background commands, monitors, subagents) ended with its earlier run')]);
  await expect.poll(() => inputsOf(stack, 'chief').filter(input => input.kind === 'interrupted').map(input => JSON.stringify(input)), { timeout: 30_000 })
    .toEqual([expect.stringContaining('ended when the Controller on its computer restarted')]);
  await expect.poll(() => statusOf('chief', 'Scroll fixes'), { timeout: 30_000 })
    .toMatchObject({ turn_in_flight: false, last_terminal_turn_status: 'finished', last_result: 'Resumed: the acceptance is green.' });
  await showsText(page, 'Resumed: the acceptance is green.');
  await context.close();
});

it('E41: a sub-session whose turn a Controller restart ended while it waited on an approval is told to resume, and no longer waits on it', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('tracker'));
  await teamOf(stack, context);
  await showsText(page, 'Tracker is ready.');
  await hasToolsOf(stack, 'tracker');
  const worker = await startSub('tracker', 'Preview', 'Deploy the preview.');
  await expect.poll(() => inputsOf(stack, 'tracker').map(input => input.kind), { timeout: 30_000 }).toContain('needs_you');

  await stack.stopController();
  await stack.startController();

  await expect.poll(() => workerSent(worker).filter(text => text.includes(RESTARTED)), { timeout: 30_000 })
    .toEqual([expect.stringContaining('Your running turn ended with its earlier run')]);
  await expect.poll(() => inputsOf(stack, 'tracker').filter(input => input.kind === 'interrupted').length, { timeout: 30_000 }).toBe(1);
  await expect.poll(() => statusOf('tracker', 'Preview'), { timeout: 30_000 })
    .toMatchObject({ turn_in_flight: false, last_terminal_turn_status: 'finished', last_result: 'Resumed: deployed.' });
  await context.close();
});

it('E41: a standing bot whose own background work a Controller restart ended is woken with what ended, and its chief hears it from the bot', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('chief'));
  await teamOf(stack, context);
  // The first case left a long conversation, so the page opens at its end, far below this first reply: the page holds it, unrendered.
  await holdsText(page, 'Chief is ready.');
  await hasToolsOf(stack, 'chief');
  const before = workers().length;
  expect(await stack.provider.useTool('chief', 'create_bot', { name: 'Runner', mission: 'Keep the soak runs.' })).toMatchObject({ status: 'ready' });
  await expect.poll(() => workers().length, { timeout: 20_000 }).toBe(before + 1);
  const runner = workers().at(-1)!;
  await hasToolsOf(stack, runner);
  expect(await stack.provider.useTool('chief', 'message', { priority: 'urgent', to: 'Runner', text: 'Run the nightly soak.' })).toMatchObject({ outcome: 'delivered' });
  await expect.poll(() => stack.provider.history(runner).some(row => row.text === 'Started the soak and its logger in the background.'), { timeout: 20_000 }).toBe(true);
  await expect.poll(() => stack.provider.session(runner)?.isRunning(), { timeout: 20_000 }).toBe(false);

  await stack.stopController();
  await stack.startController();

  await expect.poll(() => inputsOf(stack, runner).filter(input => input.kind === 'restarted'), { timeout: 30_000 })
    .toEqual([expect.objectContaining({ body: expect.stringContaining('your 2 background tasks (background commands, monitors, subagents) ended with its earlier run') })]);
  await expect.poll(() => inputsOf(stack, 'chief').flatMap(input => input.kind === 'assistant' && input.from === 'Runner' ? [input.body] : []), { timeout: 30_000 })
    .toEqual([expect.stringContaining('2 background tasks of mine ended with its earlier run. I was told to resume.')]);
  // It resumed in a turn of its own and is not held as working once that turn ended.
  await expect.poll(() => stack.provider.history(runner).some(row => row.text === 'Resumed the nightly soak.'), { timeout: 30_000 }).toBe(true);
  const runnerStatus = async () => ((await stack.provider.useTool('chief', 'list_bots', {})) as { bots: Array<{ name: string; presence?: { state: string } }> }).bots.find(bot => bot.name === 'Runner')?.presence?.state;
  await expect.poll(runnerStatus, { timeout: 30_000 }).not.toBe('working');
  await context.close();
});
