// E32: a bot reads a Host's scheduling data over the real Relay and a real Controller: the machine's trend, the Controller's own sessions with their CPU and
// memory, and the stability of the connection. A program that is not the Controller's (a real process whose command line carries a marker) is never shown.
import { spawn, type ChildProcess } from 'node:child_process';
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools as hasToolsOf, team as teamOf } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';
import { showsText } from './page.js';

const MARKER = 'ForeignProgramMarker7731';
let stack: Stack, browser: Browser, session: ChildProcess, foreign: ChildProcess;
beforeAll(async () => {
  // The session's native process and an unrelated program: both are real processes the Controller's process table can see.
  session = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', 'session-process'], { stdio: 'ignore' });
  foreign = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', MARKER], { stdio: 'ignore' });
  stack = await startStack({ teams: true, tools: true, summaryIntervalMs: 150, nativeProcess: nativeSessionId => nativeSessionId === 'chief' ? { pid: session.pid!, alive: true } : undefined,
    sessions: { chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan.' }, { role: 'assistant', text: 'Ready.' }] } } });
  browser = await launchBrowser();
});
afterAll(async () => { session?.kill(); foreign?.kill(); await browser?.close(); await stack?.close(); });

type Listed = { hosts: Array<{ id: string; trend15m?: { direction: string; cpu?: { avg: number }; memory?: { avg: number } }; now?: { cpu?: number; memory?: { total: number } }; controllerSessions?: { count: number; memory: number };
  stability?: { drops1h: { total: number }; drops24h: { total: number } } }> };

it('E32: list_hosts shows the trend, the Controller sessions and the stability, and read_host names each session, with no other program anywhere', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('chief'));
  await teamOf(stack, context);
  await showsText(page, 'Ready.');
  await hasToolsOf(stack, 'chief');
  let listed: Listed['hosts'][number] | undefined;
  await expect.poll(async () => {
    listed = ((await stack.provider.useTool('chief', 'list_hosts', {})) as Listed).hosts.find(host => host.id === stack.hostId);
    return listed?.trend15m !== undefined && (listed.controllerSessions?.count ?? 0) > 0;
  }, { timeout: 20_000, interval: 300 }).toBe(true);
  expect(listed).toMatchObject({ trend15m: { direction: expect.stringMatching(/rising|steady|falling/) }, now: { memory: { total: expect.any(Number) } },
    controllerSessions: { count: 1, memory: expect.any(Number) }, stability: { drops1h: { total: 0 }, drops24h: { total: 0 } } });
  expect(listed!.controllerSessions!.memory).toBeGreaterThan(1_000_000);

  const read = await stack.provider.useTool('chief', 'read_host', { host: stack.hostId }) as { sessions?: Array<{ title?: string; by: string; provider: string; memory: number }> };
  expect(read.sessions).toEqual([expect.objectContaining({ by: 'Chief', provider: expect.any(String), memory: expect.any(Number) })]);
  for (const payload of [listed, read]) expect(JSON.stringify(payload)).not.toContain(MARKER);
  await context.close();
});
