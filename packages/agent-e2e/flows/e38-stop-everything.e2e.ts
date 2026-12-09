// E38, stop everything: the real Relay and Controller, with scripted sessions that take tools. Chief has a sub-session whose turn waits on an approval;
// the person stops everything Chief runs through the page's own chains route. Chief's Host and the sub-session's Host each carry out their part and
// confirm it on Chief's record, and Chief reads what was stopped with its next input. `E2E_BROWSER=webkit` runs it in WebKit.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools, inputs, team } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true, turns: text => text.includes('Deploy the branch.') ? [{ approval: 'Deploy?', command: 'deploy --all' }] : undefined,
    sessions: { chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] } } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

type Teams = { teams: Array<{ id: string; task?: { state: string }; inbox?: { botId: string; stops?: Array<{ by: string; requested: { seats: number }; confirmed: { seats: number } }> }; members: Array<{ stopAll?: { at: number } }> }> };

it('E38: stopping everything a bot runs reaches its session and its sub-session, is confirmed by their Host, and the bot is told', async () => {
  const { context } = await openPage(browser, stack.origin + '/');
  await team(stack, context);
  await hasTools(stack, 'chief');
  const status = await (await context.request.get(stack.origin + '/auth/status')).json() as { basePath: string };
  const teams = async () => (await (await context.request.get(`${stack.origin}${status.basePath}v1/remote/teams`)).json()) as Teams;

  await stack.provider.useTool('chief', 'create_sub_session', { name: 'Deploy', prompt: 'Deploy the branch.' });
  await expect.poll(async () => (await teams()).teams.find(item => item.task)?.task?.state, { timeout: 20_000 }).toBe('needs_input');
  // A message for Chief makes its inbox; it is what a stop withdraws if it still waits.
  await stack.provider.useTool('tracker', 'message', { to: 'Chief', text: 'The build is green.', priority: 'urgent' });
  await expect.poll(async () => (await teams()).teams.find(item => item.inbox)?.inbox?.botId, { timeout: 20_000 }).toBeDefined();
  const chief = (await teams()).teams.find(item => item.inbox && item.members.length)!.inbox!.botId;

  const stopped = await (await context.request.post(`${stack.origin}${status.basePath}v1/remote/chains/action`, { headers: { origin: stack.origin },
    data: { action: 'stop_all', botId: chief, reason: 'Wrong branch.' } })).json() as { bots: Array<{ botId: string; seats: number }> };
  expect(stopped.bots[0]).toMatchObject({ seats: 2 });
  const record = async () => (await teams()).teams.find(item => item.inbox?.botId === chief)?.inbox?.stops?.at(-1);
  await expect.poll(async () => (await record())?.confirmed.seats, { timeout: 20_000 }).toBe(2);
  expect(await record()).toMatchObject({ by: 'the person' });

  // Chief reads the line with its next input; the line alone started no turn.
  await stack.provider.useTool('tracker', 'message', { to: 'Chief', text: 'Anything else?', priority: 'urgent', operationId: 'e38-next' });
  await expect.poll(() => inputs(stack, 'chief').filter(input => input.kind === 'stopped').length, { timeout: 20_000 }).toBe(1);
  expect(inputs(stack, 'chief').find(input => input.kind === 'stopped')).toMatchObject({ by: 'the person' });
  await context.close();
});

it('E38: a bot its chief recruited, whose work the person stopped with stop everything, still starts a sub-session', async () => {
  const { context } = await openPage(browser, stack.origin + '/');
  await team(stack, context);
  await hasTools(stack, 'chief');
  const status = await (await context.request.get(stack.origin + '/auth/status')).json() as { basePath: string };
  const teams = async () => (await (await context.request.get(`${stack.origin}${status.basePath}v1/remote/teams`)).json()) as Teams & { teams: Array<{ title: string; task?: { title?: string } }> };

  expect(await stack.provider.useTool('chief', 'create_bot', { name: 'Scribe', mission: 'Keep the release notes.' })).toMatchObject({ status: 'ready' });
  const scribe = () => stack.provider.known().filter(id => id.includes('-new-')).find(id => stack.provider.given(id)?.instructions?.includes('Keep the release notes.'));
  await expect.poll(scribe, { timeout: 20_000 }).toBeDefined();
  await hasTools(stack, scribe()!);
  const botId = (await teams()).teams.find(item => item.title === 'Scribe\'s inbox')!.inbox!.botId;
  const stopped = await context.request.post(`${stack.origin}${status.basePath}v1/remote/chains/action`, { headers: { origin: stack.origin }, data: { action: 'stop_all', botId, reason: 'Too long.' } });
  expect(stopped.ok()).toBe(true);

  expect(await stack.provider.useTool(scribe()!, 'create_sub_session', { name: 'Drafter', prompt: 'Draft the notes.' })).toMatchObject({ status: 'working' });
  await expect.poll(async () => (await teams()).teams.find(item => item.task?.title === 'Drafter')?.task?.state, { timeout: 20_000 }).not.toBe('needs_input');
  await context.close();
});
