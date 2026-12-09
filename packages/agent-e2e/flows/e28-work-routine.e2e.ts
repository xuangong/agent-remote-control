// E28, the work routine of a bot with open board items: the real page, Relay and Controller, with a scripted session that takes tools. The Relay keeps the
// routine while the board has an open item; the person's Test wakes the bot with the short message (the signal, no reminder to read the board and staff),
// and the run is recorded as woke. A scheduled check waits five minutes and is covered with a fake clock in the relay-core unit tests.
// `E2E_BROWSER=webkit` runs it in WebKit.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ChainView } from '@orchardworks/agent-remote-protocol';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools, team } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  // The turn that follows the frame costs 1,000 input and 100 output tokens of Sonnet: $0.003 + $0.0015.
  stack = await startStack({ teams: true, tools: true, model: 'claude-sonnet-4-5',
    turns: text => text.includes('Signal: started by hand') ? [{ reply: 'Noted.' }, { usage: { inputTokens: 1_000, outputTokens: 100 } }] : undefined,
    sessions: { chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] } } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

it('E28: an open board item gives the bot a work routine, and the person\'s Test wakes it with the short message and prices the run', async () => {
  const { context } = await openPage(browser, stack.origin + '/?page=settings&group=assistants');
  const status = await (await context.request.get(stack.origin + '/auth/status')).json() as { basePath: string };
  const chains = `${stack.origin}${status.basePath}v1/remote/chains`;
  const view = async () => await (await context.request.get(chains)).json() as ChainView;
  const act = async (action: unknown) => { const response = await context.request.post(`${chains}/action`, { headers: { origin: stack.origin }, data: action }); if (!response.ok()) throw new Error(`${response.status()} ${await response.text()}`); return response.json(); };
  await team(stack, context);
  await hasTools(stack, 'chief');

  await stack.provider.useTool('chief', 'update_board', { items: [{ title: 'Release notes', status: 'working' }] });
  await expect.poll(async () => Object.values((await view()).routines ?? {}).flat().some(routine => routine.work), { timeout: 15_000 }).toBe(true);
  const botId = Object.keys((await view()).routines!)[0]!;
  const work = async () => ((await view()).routines?.[botId] ?? []).find(routine => routine.work)!;
  expect(await work()).toMatchObject({ name: 'work', by: 'system', schedule: { kind: 'quiet', minutes: 5 }, beat: { step: 0 } });

  // Chief has taken its standing instructions and finished that turn, so the run's frame is a turn of its own. Input the session confirmed it
  // started leaves the Team's messages once settled, so what shows it was taken is the session's own input; the seat must then be idle.
  const inbox = async () => ((await (await context.request.get(`${stack.origin}${status.basePath}v1/remote/teams`)).json()) as { teams: Array<{ inbox?: unknown; messages: Array<{ status: string }>; members: Array<{ activity: string }> }> }).teams.find(item => item.inbox);
  await expect.poll(() => stack.provider.session('chief')!.sent.some(text => text.startsWith('[Your standing instructions')), { timeout: 15_000 }).toBe(true);
  await expect.poll(async () => { const found = await inbox(); return !!found && found.messages.every(message => message.status === 'accepted') && found.members[0]?.activity === 'idle'; }, { timeout: 15_000 }).toBe(true);
  await act({ action: 'routine_test', botId, name: 'work' });
  // The bot's session is sent the frame, possibly joined to its standing instructions, which it had not yet taken.
  const sent = () => stack.provider.session('chief')!.sent.join('\n\n');
  await expect.poll(() => sent().includes('[Routine "work" · woke]\nSignal: started by hand\n'), { timeout: 20_000 }).toBe(true);
  expect(sent()).not.toContain('read your board');
  expect(sent()).not.toContain('Nothing has reached you for a while');
  await expect.poll(async () => (await work()).runs[0], { timeout: 30_000 }).toMatchObject({ trigger: 'test', outcome: 'woke', state: 'done', tokens: 1_100 });
  // The run's cost is the recorded usage against the price table, and the routine's tally for the day carries it.
  const done = await work();
  expect(done.runs[0]!.usd).toBeCloseTo(0.0045, 6);
  expect(done.usage).toEqual([expect.objectContaining({ tokens: 1_100, runs: 1 })]);
  expect(done.usage![0]!.usd).toBeCloseTo(0.0045, 6);
  await context.close();
});
