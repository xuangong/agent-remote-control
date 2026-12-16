// E68 (item 128), delivery and start under a bad moment: the real Relay and Controller with a scripted provider. A claim's answer arrives
// after the Controller's 15 s deadline, as it did while the account's object was overloaded: the input still reaches the sub-session once,
// and nobody is asked about it. A Relay reset while a sub-session's seats are being created leaves them unanswered: the sub-session still
// starts by itself once the Controller is back, and its result reaches its bot.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools, inputs, said, team } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';

/** Longer than the Controller's deadline for a Team request (`remote-host-uplink-client.ts`), so the first claim times out there. */
const PAST_CLAIM_DEADLINE_MS = 16_000;

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true,
    turns: text => text.includes('Collect the logs.') ? [{ reply: 'Logs saved.' }] : text.includes('Count the files.') ? [{ reply: 'Twelve files.' }] : undefined,
    sessions: {
      chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
    } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

const newSessions = () => stack.provider.known().filter(id => id.includes('-new-'));
/** What the sub-session's own session was given whose text names the work. */
const given = (nativeSessionId: string, work: string) => (stack.provider.session(nativeSessionId)?.sent ?? []).filter(text => text.includes(work));

it('E68: a claim answered after the Controller\'s deadline is claimed again and delivered once, and nobody is asked about it', async () => {
  const { context } = await openPage(browser, stack.sessionUrl('chief'));
  await team(stack, context);
  await hasTools(stack, 'chief');
  // The Controller's claims wait on their way to the Relay past its deadline, then go through in order.
  await stack.stopController();
  const release = await stack.holdUplink(text => text.includes('"type":"team_request"') && text.includes('"action":"claim"'));
  await stack.startController();
  await hasTools(stack, 'chief');
  const before = newSessions().length;
  await stack.provider.useTool('chief', 'create_sub_session', { name: 'Logs', prompt: 'Collect the logs.' });
  await expect.poll(() => newSessions().length, { timeout: 20_000 }).toBe(before + 1);
  const worker = newSessions().at(-1)!;
  await new Promise(resolve => setTimeout(resolve, PAST_CLAIM_DEADLINE_MS));
  expect(given(worker, 'Collect the logs.')).toEqual([]);
  release();

  // The brief reaches the sub-session once; its result reaches Chief; nothing says a delivery is unknown or that anyone is needed.
  await expect.poll(() => given(worker, 'Collect the logs.').length, { timeout: 30_000 }).toBe(1);
  await expect.poll(() => inputs(stack, 'chief').map(input => input.kind), { timeout: 30_000 }).toContain('done');
  await new Promise(resolve => setTimeout(resolve, 4_000));
  expect(given(worker, 'Collect the logs.')).toHaveLength(1);
  expect(inputs(stack, 'chief').map(input => input.kind)).not.toContain('needs_you');
  expect(said(stack, 'chief').join('\n')).not.toContain('is unknown');
  await context.close();
}, 120_000);

it('E68: a sub-session whose seats a Relay reset left unanswered starts by itself once the Controller is back, and reports to its bot', async () => {
  const { context } = await openPage(browser, stack.sessionUrl('chief'));
  await hasTools(stack, 'chief');
  // The Controller's answers to the Relay's seat requests wait; the Relay resets while it waits for them.
  await stack.stopController();
  const release = await stack.holdUplink(text => text.includes('"type":"rpc_response"') && text.includes('creation\\":\\"ready'));
  await stack.startController();
  await hasTools(stack, 'chief');
  const before = newSessions().length, doneBefore = inputs(stack, 'chief').filter(input => input.kind === 'done').length;
  const creating = stack.provider.useTool('chief', 'create_sub_session', { name: 'Files', prompt: 'Count the files.' }).catch(error => error);
  await new Promise(resolve => setTimeout(resolve, 2_000));
  await stack.restartRelay();
  release();
  await creating;

  // Once the Controller is back the Relay asks for the seats again: the Controller answers with the seats it made, creates the session once,
  // and the sub-session runs its brief and reports.
  await expect.poll(() => inputs(stack, 'chief').filter(input => input.kind === 'done').length, { timeout: 60_000 }).toBe(doneBefore + 1);
  const created = newSessions().slice(before);
  expect(created).toHaveLength(1);
  expect(given(created[0]!, 'Count the files.')).toHaveLength(1);
  await context.close();
}, 120_000);
