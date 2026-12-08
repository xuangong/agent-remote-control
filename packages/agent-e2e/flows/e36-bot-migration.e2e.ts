// E36, a bot moves to another computer (`bot-migration.md`): the real page, Relay and two Controllers with scripted providers, smart reading
// switched off on both Hosts. The bot's main session is still read from the Relay's journal (item 23), so the move may start. The person
// starts the move to the second Host with another agent; the bot is asked for its checkpoint and reports ready; a new session starts on the
// second Host and becomes the bot's main session with the same id, board and memory; it reads its opening note and its predecessor's
// conversation from the journal, even with the first Host stopped; the old runtime is let go. Desktop viewport; `E2E_BROWSER=webkit` runs it in WebKit.
// Both folders are real git clones of one bare repository (the target is never cloned for the bot): a move to a folder of another repository is
// refused before the bot is asked, and the move to the clone passes the folder check twice, before the checkpoint and with the pushed branch.
import { execFileSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, BrowserContext } from '@playwright/test';
import type { MoveReadiness, MoveStatus } from '@orchardworks/agent-remote-protocol';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools, team } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';
import { pairSecondHost, showsText } from './page.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true, workspaces: true, smartReading: false,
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
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 'E2E', GIT_AUTHOR_EMAIL: 'e2e@example.com', GIT_COMMITTER_NAME: 'E2E', GIT_COMMITTER_EMAIL: 'e2e@example.com' } });
/** A folder that becomes a git repository whose origin is `origin`. */
const repository = async (folder: string, origin: string) => { await mkdir(folder, { recursive: true }); git(folder, 'init', '-q'); git(folder, 'remote', 'add', 'origin', origin); };
const checkOf = async (context: BrowserContext, botId: string, target: { hostId: string; providerId: string; cwd: string }) =>
  await (await context.request.get(`${await basePath(context)}v1/remote/bots/${botId}/move/check?${new URLSearchParams(target)}`)).json() as MoveReadiness;
const moveOf = async (context: BrowserContext, botId: string) => await (await context.request.get(`${await basePath(context)}v1/remote/bots/${botId}/move`)).json() as MoveStatus;

it('E36: a bot moves to another computer and agent, keeps who it is, reads its predecessor, and its old runtime is let go', async () => {
  const studio = await pairSecondHost(stack, { name: 'Studio', installationId: 'e2e-e36-studio', teams: true, workspaces: true, tools: true, providerId: 'codex', displayName: 'Codex', sessions: {} });
  try {
    // The bot's folder and the Studio's folder are clones of one origin; the bot pushed feat/parser. Another folder on the Studio is a lexer repository.
    const origin = join(stack.state, 'parser.git'), lexer = join(studio.workspace!, 'lexer');
    await mkdir(origin); git(origin, 'init', '--bare', '-q');
    await repository(stack.workspace, origin);
    git(stack.workspace, 'commit', '-q', '--allow-empty', '-m', 'lexer done');
    git(stack.workspace, 'push', '-q', 'origin', 'HEAD:refs/heads/main', 'HEAD:refs/heads/feat/parser');
    await repository(studio.workspace!, origin);
    await repository(lexer, join(stack.state, 'lexer.git'));
    const { context, page } = await openPage(browser, stack.sessionUrl('chief'));
    await team(stack, context);
    await hasTools(stack, 'chief');
    await showsText(page, 'The lexer is done; the parser is next.');
    // The bot keeps a board item and a fact; both must survive the move.
    await stack.provider.useTool('chief', 'update_board', { items: [{ title: 'Ship the parser', status: 'working' }] });
    // A lasting fact is the profile, every turn's; a note is working context kept with the bot's inbox (coordination gaps design 3). Both move with it.
    await stack.provider.useTool('chief', 'remember', { text: 'The release branch is release/2.0.', tier: 'profile' });
    await stack.provider.useTool('chief', 'remember', { text: 'The parser tests are flaky on Linux.' });
    const before = await botOf(context, 'Chief');
    expect(before.binding).toMatchObject({ hostId: stack.hostId, nativeSessionId: 'chief' });
    // Smart reading is off for every provider of the first Host, yet the bot's main session has a journal: the move is not refused for it.
    expect(await (await context.request.get(`${await basePath(context)}v1/remote/hosts/${stack.hostId}/smart-reading`)).json()).toEqual({ providers: [] });

    // The Studio's lexer folder is another repository: the check says so, a start is refused as target_not_ready, and the bot is asked nothing.
    const other = { hostId: studio.hostId, providerId: 'codex', cwd: lexer };
    expect((await checkOf(context, before.botId, other)).checks.find(check => check.key === 'same_repository')).toMatchObject({ state: 'fail', code: 'other_repository' });
    const refused = await context.request.post(`${await basePath(context)}v1/remote/bots/${before.botId}/move`, { headers: { origin: stack.origin }, data: other });
    expect(refused.status()).toBe(409);
    expect(await refused.json()).toMatchObject({ code: 'target_not_ready', error: expect.stringContaining('not the same repository') });
    expect((await moveOf(context, before.botId)).move).toBeUndefined();
    expect(stack.provider.session('chief')?.sent.some(text => text.includes('[Move · checkpoint')) ?? false).toBe(false);
    // The Studio's clone of the same origin passes, the branch still to come; the lexer folder inside it is a local change, a warning only.
    const clone = { hostId: studio.hostId, providerId: 'codex', cwd: studio.workspace! };
    const ready = await checkOf(context, before.botId, clone);
    expect(ready.ready).toBe(true);
    expect(Object.fromEntries(ready.checks.map(check => [check.key, check.code ? `${check.state} ${check.code}` : check.state])))
      .toEqual({ folder: 'pass', repository: 'pass', same_repository: 'pass', branch: 'pending branch_pending', clean: 'warn local_changes', provider: 'pass' });

    const started = await context.request.post(`${await basePath(context)}v1/remote/bots/${before.botId}/move`, { headers: { origin: stack.origin }, data: clone });
    expect(started.status(), await started.text()).toBe(200);
    expect(((await started.json()) as MoveStatus).move).toMatchObject({ phase: 'checkpoint', target: { hostId: studio.hostId, providerId: 'codex' } });
    // The bot is asked for its checkpoint between its turns, and reports it ready with a handoff note.
    await expect.poll(() => stack.provider.session('chief')?.sent.some(text => text.includes('[Move · checkpoint')) ?? false, { timeout: 20_000 }).toBe(true);
    await expect(stack.provider.useTool('chief', 'report_move_readiness', { ready: true, handoff: 'The parser needs its error recovery next.', branch: 'feat/parser' }))
      .resolves.toMatchObject({ message: expect.stringContaining('Recorded') });
    await expect.poll(async () => { const move = (await moveOf(context, before.botId)).move; return move?.phase === 'failed' ? `failed: ${move.failure} ${move.reason}` : move?.phase; }, { timeout: 30_000 }).toBe('moved');
    // The Studio reached the pushed branch with its own access before anything moved.
    expect((await moveOf(context, before.botId)).move?.readiness?.checks.find(check => check.key === 'branch')).toEqual({ key: 'branch', state: 'pass', branch: 'feat/parser' });

    // The bot is the same bot, now on the second Host with Codex, in the folder chosen.
    const after = await botOf(context, 'Chief');
    expect(after.botId).toBe(before.botId);
    expect(after.binding).toMatchObject({ hostId: studio.hostId, providerId: 'codex' });
    expect(after.memory?.map(fact => fact.text)).toContain('The release branch is release/2.0.');
    const inboxes = (await (await context.request.get(`${await basePath(context)}v1/remote/teams`)).json()) as { teams: Array<{ inbox?: { botId: string; memory?: { notes: Array<{ text: string }> } } }> };
    expect(inboxes.teams.find(item => item.inbox?.botId === before.botId)?.inbox?.memory?.notes.map(note => note.text)).toEqual(['The parser tests are flaky on Linux.']);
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
