// E43 (content reads): a bot follows its sub-session through the real Relay and Controller with a scripted provider. read_sub_session
// returns content only: every message the sub-session wrote, in order, with its tool calls folded into work lines; a second read returns
// only what is new; detail reads a tool call whole; view full returns the old whole page. The flow prints the size of each read.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools as hasToolsOf, inputs as inputsOf, team as teamOf } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';

const LOG = 'error: disk full at /var/log/app.log line 4096\n'.repeat(400);
let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true, turns: text => text.includes('Collect the logs.')
    ? [{ reply: 'Looking at the logs first.' }, { tool: 'command', input: 'cat /var/log/app.log', output: LOG, ms: 1 }, { reply: 'The disk is full.' },
      { tool: 'command', input: 'du -sh /var/log', output: LOG, ms: 1 }, { reply: 'Logs saved in /tmp/logs.' }]
    : text.includes('Compress them.') ? [{ tool: 'command', input: 'gzip /tmp/logs/*', output: LOG, ms: 1 }, { reply: 'Compressed to 3 MB.' }] : undefined, sessions: {
    chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
    tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
  } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

interface ContentRead { lines?: Array<{ agent?: string; work?: string; seq: number | string }>; entries?: unknown[]; note?: string; unread?: boolean }
const said = (read: ContentRead) => (read.lines ?? []).flatMap(line => line.agent ? [line.agent] : []);

it('E43: a bot reads its sub-session as content only, then only what is new, and a tool call whole on request', async () => {
  const { context } = await openPage(browser, stack.sessionUrl('chief'));
  await teamOf(stack, context);
  await hasToolsOf(stack, 'chief');
  await stack.provider.useTool('chief', 'create_sub_session', { name: 'Logs', prompt: 'Collect the logs.' });
  await expect.poll(() => inputsOf(stack, 'chief').map(input => input.kind), { timeout: 30_000 }).toContain('done');
  const read = async (args: Record<string, unknown> = {}) => {
    const result = await stack.provider.useTool('chief', 'read_sub_session', { sub_session_id: 'Logs', ...args });
    return { result: result as ContentRead, bytes: JSON.stringify(result).length };
  };

  // Content only: every word in order, the tool calls folded into work lines, none of their output.
  const first = await read();
  expect(said(first.result)).toEqual(['Looking at the logs first.', 'The disk is full.', 'Logs saved in /tmp/logs.']);
  expect(first.result.lines!.filter(line => line.work)).toHaveLength(2);
  expect(JSON.stringify(first.result)).not.toContain('disk full at');

  // A second read has nothing new; after more work it has only that work.
  const second = await read();
  expect(second.result).toMatchObject({ unread: true, lines: [], note: 'Nothing new since your last read.' });
  await stack.provider.useTool('chief', 'send_to_sub_session', { sub_session_id: 'Logs', message: 'Compress them.', title: 'Compress' });
  const caughtUp: string[] = [];
  await expect.poll(async () => { caughtUp.push(...said((await read()).result)); return caughtUp; }, { timeout: 30_000 }).toContain('Compressed to 3 MB.');
  expect(caughtUp).toEqual(['Compressed to 3 MB.']);
  // The detail query reads one tool call whole.
  const work = first.result.lines!.find(line => line.work)!;
  const detail = await read({ detail: { seq: Number(String(work.seq).split('-')[0]) } });
  expect(JSON.stringify(detail.result)).toContain('disk full at');

  // The whole page, as reads returned before, for the measure.
  const full = await read({ view: 'full', unread: false });
  process.stderr.write(`E43 read sizes: content ${first.bytes} B, nothing new ${second.bytes} B, whole page ${full.bytes} B, one tool call in detail ${detail.bytes} B\n`);
  expect(first.bytes * 10).toBeLessThan(full.bytes);
});
