// The stack and bot the routine-run flows share (E53, E53b, E53c): a chief bot with a routine that names a model, run by the person's "Test" action.
import type { Browser } from '@playwright/test';
import { expect } from 'vitest';
import type { ChainView } from '@orchardworks/agent-remote-protocol';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools, team } from './bot-team.js';
import { openPage } from './browser.js';

export const SUMMARY = 'Sum up the day on the page.', QUIET = 'Say what changed since the last run.', BROKEN = 'Sum up with a model that does not run.';
export const MODEL_ERROR = 'There is an issue with the selected model (no-such-model).';

/** A stack whose scripted provider answers each routine's prompt: a summary, a [SILENT] run, a model that fails. */
export const startRoutineStack = () => startStack({ teams: true, tools: true,
  turns: text => text.includes(BROKEN) ? [{ fail: MODEL_ERROR }] : text.includes(QUIET) ? [{ reply: 'Read the board since the last run.\n[SILENT]' }] : text.includes(SUMMARY) ? [{ reply: 'The page is current.' }] : text.includes('Hold this.') ? [{ reply: 'Holding.' }] : undefined,
  sessions: { chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
    tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] } } });

/** Opens the page, makes the chief a bot and gives it the "Progress" routine with a model; the person's chain actions and the routines' runs from then on. */
export async function routineBot(stack: Stack, browser: Browser) {
  const { context } = await openPage(browser, stack.origin + '/?page=settings&group=assistants');
  const status = await (await context.request.get(stack.origin + '/auth/status')).json() as { basePath: string };
  const chains = `${stack.origin}${status.basePath}v1/remote/chains`;
  const view = async () => await (await context.request.get(chains)).json() as ChainView;
  const act = async (action: unknown) => { const response = await context.request.post(`${chains}/action`, { headers: { origin: stack.origin }, data: action }); if (!response.ok()) throw new Error(`${response.status()} ${await response.text()}`); return response.json(); };
  await team(stack, context);
  await hasTools(stack, 'chief');
  const set = await stack.provider.useTool('chief', 'set_routine', { name: 'Progress', every_minutes: 60, prompt: SUMMARY, model: 'claude-haiku-4-5' }) as { routines: Array<{ name: string }> };
  expect(set.routines.map(routine => routine.name)).toContain('Progress');
  await expect.poll(async () => Object.keys((await view()).routines ?? {}).length, { timeout: 15_000 }).toBe(1);
  const botId = Object.keys((await view()).routines!)[0]!;
  const runs = async (name: string) => ((await view()).routines?.[botId] ?? []).find(routine => routine.name === name)?.runs ?? [];
  return { context, view, act, botId, runs };
}
