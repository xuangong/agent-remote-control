// E36, a bot moves to another computer (`bot-migration.md`): the real page, Relay and two Controllers with scripted providers, smart reading
// switched off on both Hosts. The bot's main session is still read from the Relay's journal (item 23), so the move may start. The person
// starts the move to the second Host with another agent; the bot is asked for its checkpoint and reports ready; a new session starts on the
// second Host and becomes the bot's main session with the same id, board and memory; it reads its opening note and its predecessor's
// conversation from the journal, even with the first Host stopped; the old runtime is let go. Desktop viewport; `E2E_BROWSER=webkit` runs it in WebKit.
import type { Browser, BrowserContext } from '@playwright/test';
import type { MoveStatus } from '@orchardworks/agent-remote-protocol';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools, team } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';
import { pairSecondHost, showsText } from './page.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true, smartReading: false,
    sessions: {
      chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release of the parser.' }, { role: 'assistant', text: 'The lexer is done; the parser is next.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
    } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

async function basePath(context: BrowserContext): Promise<string> {
  return stack.origin + ((await (await context.request.get(stack.origin + '/auth/status')).json()) as { basePath: string }).basePath;
}
async function botOf(context: BrowserContext, name: string): Promise<{ botId: string; binding: { hostId: string; providerId: string; nativeSessionId: string }; memory?: Array<{ text: string }> }> {
  const { groups } = await (await context.request.get(await basePath(context) + 'v1/windows')).json() as { groups: Array<{ window: { views: Array<{ id: string; binding: { hostId: string; providerId: string; nativeSessionId: string } }> }; bots?: { members: Record<string, { botId?: string; name?: string; memory?: Array<{ text: string }> }> } }> };
  for (const group of groups) for (const [viewId, member] of Object.entries(group.bots?.members ?? {})) {
    if (member.name === name && member.botId) return { botId: member.botId, binding: group.window.views.find(view => view.id === viewId)!.binding, ...(member.memory ? { memory: member.memory } : {}) };
  }
  throw new Error(`No bot ${name}.`);
}
const moveOf = async (context: BrowserContext, botId: string) => await (await context.request.get(`${await basePath(context)}v1/remote/bots/${botId}/move`)).json() as MoveStatus;

it('E36: a bot moves to another computer and agent, keeps who it is, reads its predecessor, and its old runtime is let go', async () => {
  const studio = await pairSecondHost(stack, { name: 'Studio', installationId: 'e2e-e36-studio', teams: true, workspaces: true, tools: true, providerId: 'codex', displayName: 'Codex', sessions: {} });
  try {
    const { context, page } = await openPage(browser, stack.sessionUrl('chief'));
    await team(stack, context);
    await hasTools(stack, 'chief');
    await showsText(page, 'The lexer is done; the parser is next.');
    // The bot keeps a board item and a fact; both must survive the move.
    await stack.provider.useTool('chief', 'update_board', { items: [{ title: 'Ship the parser', status: 'working' }] });
    await stack.provider.useTool('chief', 'remember', { text: 'The release branch is release/2.0.' });
    const before = await botOf(context, 'Chief');
    expect(before.binding).toMatchObject({ hostId: stack.hostId, nativeSessionId: 'chief' });
    // Smart reading is off for every provider of the first Host, yet the bot's main session has a journal: the move is not refused for it.
    expect(await (await context.request.get(`${await basePath(context)}v1/remote/hosts/${stack.hostId}/smart-reading`)).json()).toEqual({ providers: [] });

    const started = await context.request.post(`${await basePath(context)}v1/remote/bots/${before.botId}/move`, { headers: { origin: stack.origin },
      data: { hostId: studio.hostId, providerId: 'codex', cwd: studio.workspace } });
    expect(started.status(), await started.text()).toBe(200);
    expect(((await started.json()) as MoveStatus).move).toMatchObject({ phase: 'checkpoint', target: { hostId: studio.hostId, providerId: 'codex' } });
    // The bot is asked for its checkpoint between its turns, and reports it ready with a handoff note.
    await expect.poll(() => stack.provider.session('chief')?.sent.some(text => text.includes('[Move · checkpoint')) ?? false, { timeout: 20_000 }).toBe(true);
    await expect(stack.provider.useTool('chief', 'report_move_readiness', { ready: true, handoff: 'The parser needs its error recovery next.', branch: 'feat/parser' }))
      .resolves.toMatchObject({ message: expect.stringContaining('Recorded') });
    await expect.poll(async () => { const move = (await moveOf(context, before.botId)).move; return move?.phase === 'failed' ? `failed: ${move.failure} ${move.reason}` : move?.phase; }, { timeout: 30_000 }).toBe('moved');

    // The bot is the same bot, now on the second Host with Codex, in the folder chosen.
    const after = await botOf(context, 'Chief');
    expect(after.botId).toBe(before.botId);
    expect(after.binding).toMatchObject({ hostId: studio.hostId, providerId: 'codex' });
    expect(after.memory?.map(fact => fact.text)).toContain('The release branch is release/2.0.');
    const successor = after.binding.nativeSessionId;
    expect(studio.provider.startedIn(successor)).toBe(studio.workspace);
    const status = await moveOf(context, before.botId);
    expect(status.moves[0]).toMatchObject({ from: { hostId: stack.hostId, nativeSessionId: 'chief' }, to: { hostId: studio.hostId, providerId: 'codex', nativeSessionId: successor }, by: 'person' });
    // The new session is told its standing instructions, then where it came from: the handoff note, the board and the gist of the last turns.
    await expect.poll(() => studio.provider.session(successor)?.sent.find(text => text.includes('[Move · you moved here')) ?? '', { timeout: 30_000 }).toContain('The parser needs its error recovery next.');
    // The inputs that waited reach it together, in order: the standing instructions first, then the opening note.
    const delivered = studio.provider.session(successor)!.sent.join('\n');
    const opening = delivered.slice(delivered.indexOf('[Move · you moved here'));
    for (const part of ['feat/parser', 'Ship the parser (working)', 'The lexer is done; the parser is next.']) expect(opening).toContain(part);
    expect(delivered.indexOf('[Your standing instructions')).toBeGreaterThanOrEqual(0);
    expect(delivered.indexOf('[Your standing instructions')).toBeLessThan(delivered.indexOf('[Move · you moved here'));
    // It has the bot's tools, its board, and reads its predecessor from the journal.
    await expect.poll(() => studio.provider.given(successor)?.tools.map(tool => tool.name) ?? [], { timeout: 20_000 }).toContain('read_predecessor');
    expect(await studio.provider.useTool(successor, 'board', {})).toMatchObject({ items: [expect.objectContaining({ title: 'Ship the parser', status: 'working' })] });
    // The old runtime is let go on the first Host.
    await expect.poll(() => stack.provider.releases('chief'), { timeout: 20_000 }).toBeGreaterThan(0);
    // With the first Host stopped, the predecessor's conversation is still read from the Relay's journal.
    await stack.stopController();
    const read = await studio.provider.useTool(successor, 'read_predecessor', { query: 'parser' }) as { back: number; predecessor: { host: string }; turns: Array<{ role: string; text: string }> };
    expect(read).toMatchObject({ back: 1, predecessor: { host: stack.hostName } });
    expect(read.turns.map(turn => turn.text)).toEqual(expect.arrayContaining(['Plan the release of the parser.', 'The lexer is done; the parser is next.']));
    // A second move within the hour is refused.
    const again = await context.request.post(`${await basePath(context)}v1/remote/bots/${before.botId}/move`, { headers: { origin: stack.origin }, data: { hostId: stack.hostId, providerId: stack.provider.providerId, cwd: '/tmp' } });
    expect(again.status()).toBe(409);
    expect(await again.json()).toMatchObject({ code: 'move_cooldown' });
    await stack.startController();
    await context.close();
  } finally { await studio.close(); }
}, 180_000);
