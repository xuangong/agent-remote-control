import { describe, expect, it } from 'vitest';
import { MOVE_COOLDOWN_MS, MOVE_IDLE_WAIT_MS, MOVE_READINESS_WAIT_MS, type FolderRepository, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { TeamBroker } from './teams.js';
import { validSavedTeam, type SavedTeam } from './team-delivery.js';
import { committed, detached } from './drafts.js';
import type { MigrationPorts } from './bot-migration.js';

// Moving a bot to another Host (`bot-migration.md`, M5 to M16). The broker, inboxes, boards, routines and sub-sessions are real; the groups,
// the Hosts, the journal and the clock are stubs, and the scheduler's timers run when the test says.
const ATLAS = 'b_' + 'a'.repeat(32);
type Activity = 'idle' | 'working' | 'needs_you';
function fixture(options: { journal?: boolean; rebindFails?: boolean } = {}) {
  let state: SavedTeam[] = [], now = 1_000_000_000_000, sessions = 0;
  let binding = { hostId: 'mac', providerId: 'claude', nativeSessionId: 'atlas-1', title: 'Atlas' };
  const group = (): WindowGroup => ({ window: { id: 'g', title: 'g', revision: 1, views: [{ id: 'v1', placement: 'primary', binding: { ...binding } }] },
    bots: { rank: 'm', members: { v1: { botId: ATLAS, name: 'Atlas', mission: 'Build the parser.' } } } }) as unknown as WindowGroup;
  const timers: Array<{ at: number; run: () => void; cleared?: boolean }> = [];
  const activity = new Map<string, Activity>();
  const hosts: Record<string, { name: string; online: boolean; overloaded: boolean; providers: string[] }> = {
    mac: { name: 'Mac', online: true, overloaded: false, providers: ['claude'] },
    linux: { name: 'Linux', online: true, overloaded: false, providers: ['claude', 'codex'] },
    busy: { name: 'Busy', online: true, overloaded: true, providers: ['claude'] },
    away: { name: 'Away', online: false, overloaded: false, providers: ['claude'] },
  };
  /** Each session's conversation, as journal entries; the newest last. */
  const journals = new Map<string, Array<{ role: 'user' | 'assistant'; text: string }>>();
  journals.set('mac/atlas-1', [{ role: 'user', text: 'Please build the parser.' }, { role: 'assistant', text: 'The lexer is done; the parser is next.' }]);
  const created: Array<{ hostId: string; providerId: string; cwd: string; nativeSessionId: string }> = [];
  const released: string[] = [], rebinds: string[] = [], reads: Array<{ session: string; before?: unknown }> = [];
  /** What each Host's Controller answers about a folder (`host:path`); a folder not named is a clean clone of the parser that has the pushed branches. */
  const folders = new Map<string, FolderRepository | undefined>(), pushed = new Set(['feat/parser']);
  const folderChecks: Array<{ host: string; path: string; sources: readonly string[]; branch?: string }> = [];
  const parser = (): FolderRepository => ({ folder: true, repository: { remotes: [{ name: 'origin', repository: 'github.com/orchard/parser' }], changes: 0 } });
  const migration: MigrationPorts = {
    target: async (hostId, providerId) => { const host = hosts[hostId]; return host ? { name: host.name, online: host.online, overloaded: host.overloaded, providerPresent: host.providers.includes(providerId) } : undefined; },
    hostName: hostId => hosts[hostId]?.name ?? hostId,
    folder: async (hostId, _providerId, where, request) => {
      const path = 'path' in where ? where.path : `session:${where.nativeSessionId}`;
      folderChecks.push({ host: hostId, path, sources: request.sources, ...(request.branch ? { branch: request.branch } : {}) });
      const answer = structuredClone(folders.has(`${hostId}:${path}`) ? folders.get(`${hostId}:${path}`) : parser());
      const origin = answer?.repository?.remotes.find(remote => !request.sources.length || request.sources.includes(remote.repository));
      if (answer?.repository && request.branch && origin) answer.repository.branch = { remote: origin.name, state: pushed.has(request.branch) ? 'found' : 'missing' };
      return answer;
    },
    hasJournal: async (hostId, _providerId, nativeSessionId) => options.journal !== false && journals.has(`${hostId}/${nativeSessionId}`),
    activity: (hostId, _providerId, nativeSessionId) => activity.get(`${hostId}/${nativeSessionId}`) ?? 'idle',
    createSession: async (hostId, request) => { const nativeSessionId = `atlas-${++sessions + 1}`; created.push({ hostId, providerId: request.providerId, cwd: request.cwd, nativeSessionId }); journals.set(`${hostId}/${nativeSessionId}`, []); return { nativeSessionId }; },
    rebind: async (_bot, next) => { if (options.rebindFails) throw new Error('The group changed.'); rebinds.push(`${next.hostId}/${next.providerId}/${next.nativeSessionId}`); binding = { ...next }; },
    release: (hostId, _providerId, nativeSessionId) => { released.push(`${hostId}/${nativeSessionId}`); },
    readPage: async (hostId, providerId, nativeSessionId, request) => {
      reads.push({ session: `${hostId}/${nativeSessionId}`, ...(request.before ? { before: request.before } : {}) });
      const turns = journals.get(`${hostId}/${nativeSessionId}`);
      if (!turns) return undefined;
      const end = request.before ? request.before.seq : turns.length, start = Math.max(0, end - request.limit);
      return { epoch: 'e1', hasOlder: start > 0, ...(start > 0 ? { startCursor: { epoch: 'e1', seq: start } } : {}),
        entries: turns.slice(start, end).map((turn, index) => ({ providerId, timestamp: new Date(1_700_000_000_000 + (start + index) * 1000).toISOString(),
          item: turn.role === 'user' ? { type: 'user_message', text: turn.text } : { type: 'assistant_message', text: turn.text } })) };
    },
    scheduler: { setTimeout: (run, delayMs) => { const timer = { at: now + delayMs, run }; timers.push(timer); return timer; }, clearTimeout: timer => { (timer as { cleared?: boolean }).cleared = true; } },
  };
  const broker = new TeamBroker({
    resolveSession: (hostId, providerId, nativeSessionId) => ({ controllerId: hostId, providerId, nativeSessionId }),
    read: () => state, now: () => now, assertHost: () => {},
    // Every Team a change leaves must be valid, as the Relay's own store checks.
    change: async update => { let result: unknown; const next = committed.produce(state, draft => { result = structuredClone(detached(update(draft))); });
      const invalid = next.filter(team => !validSavedTeam(team)); if (invalid.length) throw new Error(`A Team record is invalid: ${JSON.stringify(invalid.map(team => team.title))}`); state = next; return result as never; },
    createSeat: async (hostId, seat) => ({ ...seat.member, hostId, creation: 'ready', activity: 'idle', cwd: seat.member.cwd ?? '/repo', ...(seat.member.nativeSessionId ? {} : { nativeSessionId: `worker-${++sessions}` }) }),
    tasks: { capable: () => true, assertHost: () => {} },
    assistants: { groups: () => [group()], capable: () => true },
    migration,
  });
  const as = (nativeSessionId: string) => ({ providerId: binding.providerId, nativeSessionId });
  const call = (hostId: string, who: string, action: Record<string, unknown>) => broker.hostCall(hostId, { ...action, owner: { providerId: binding.providerId, nativeSessionId: who } } as never) as Promise<any>;
  const atlas = (action: Record<string, unknown>) => call(binding.hostId, binding.nativeSessionId, action);
  /** Runs the timers that are due after the clock moves on. */
  const advance = async (ms: number) => {
    now += ms;
    for (const timer of timers.filter(item => !item.cleared && item.at <= now).sort((a, b) => a.at - b.at)) { timer.cleared = true; timer.run(); }
    for (let turn = 0; turn < 10; turn++) await new Promise(resolve => setImmediate(resolve));
  };
  const inbox = () => state.find(team => team.inbox?.botId === ATLAS && team.status === 'active')!;
  const texts = () => inbox().messages.map(message => message.text);
  /** The Host accepted every queued input of the bot's inbox, in its current session. */
  const deliverAll = () => { state = committed.produce(state, teams => { for (const team of teams) if (team.inbox) for (const message of team.messages) if (message.status === 'queued') Object.assign(message, { status: 'accepted', acceptance: 'started',
    resolvedTarget: { controllerId: team.members[0]!.hostId, providerId: team.members[0]!.providerId, nativeSessionId: team.members[0]!.nativeSessionId } }); }); };
  const settle = async () => { for (let turn = 0; turn < 10; turn++) await new Promise(resolve => setImmediate(resolve)); };
  return { folders, pushed, folderChecks, parser, broker, migrations: broker.migrations!, deliverAll, call, atlas, as, advance, settle, inbox, texts, activity, hosts, journals, created, released, rebinds, reads, binding: () => binding, state: () => state, now: () => now };
}
type Fixture = ReturnType<typeof fixture>;
const LINUX = { hostId: 'linux', providerId: 'claude', cwd: '/work/parser' };
/** Starts a move to `target` and has the bot report that it is ready; the move then runs once the bot is idle. */
async function moveTo(f: Fixture, target = LINUX, report: Record<string, unknown> = { ready: true, handoff: 'Parser half done; tests in parser.test.ts.', branch: 'feat/parser' }, options: { turnKeepsRunning?: boolean } = {}) {
  await f.migrations.start(ATLAS, target, 'person');
  // The bot reports from a turn of its own, which keeps running when `turnKeepsRunning`.
  if (options.turnKeepsRunning) f.activity.set(`${f.binding().hostId}/${f.binding().nativeSessionId}`, 'working');
  await f.atlas({ action: 'report_move_readiness', ...report });
  await f.settle();
}

describe('what refuses a move (M7)', () => {
  it.each([
    ['an offline computer', { ...LINUX, hostId: 'away' }, 'target_offline'],
    ['an overloaded computer', { ...LINUX, hostId: 'busy' }, 'target_overloaded'],
    ['a computer without the agent', { ...LINUX, hostId: 'mac', providerId: 'codex' }, 'target_provider_missing'],
    ['a computer the account does not have', { ...LINUX, hostId: 'nowhere' }, 'target_unknown'],
    ['where the bot already is', { ...LINUX, hostId: 'mac' }, 'target_same'],
  ])('refuses %s', async (_name, target, code) => {
    const f = fixture();
    await expect(f.migrations.start(ATLAS, target, 'person')).rejects.toMatchObject({ status: 409, code });
    expect(f.migrations.status(ATLAS).move).toBeUndefined();
  });

  it('refuses while a turn runs or the bot waits for the person, and asks the bot nothing', async () => {
    const f = fixture();
    f.activity.set('mac/atlas-1', 'working');
    await expect(f.migrations.start(ATLAS, LINUX, 'person')).rejects.toMatchObject({ code: 'bot_working' });
    f.activity.set('mac/atlas-1', 'needs_you');
    await expect(f.migrations.start(ATLAS, LINUX, 'person')).rejects.toMatchObject({ code: 'bot_needs_you' });
    expect(f.state().find(team => team.inbox)?.messages ?? []).toEqual([]);
  });

  it('refuses a bot whose conversation the Relay keeps no journal of', async () => {
    const f = fixture({ journal: false });
    await expect(f.migrations.start(ATLAS, LINUX, 'person')).rejects.toMatchObject({ code: 'source_no_journal' });
  });

  it('refuses a second move while one is under way, and an unknown bot with 404', async () => {
    const f = fixture();
    await f.migrations.start(ATLAS, LINUX, 'person');
    await expect(f.migrations.start(ATLAS, { ...LINUX, providerId: 'codex' }, 'person')).rejects.toMatchObject({ code: 'move_in_progress' });
    await expect(f.migrations.start('b_' + 'f'.repeat(32), LINUX, 'person')).rejects.toMatchObject({ status: 404 });
  });
});

describe('the checkpoint (M8 to M10)', () => {
  it('asks the bot to reach a checkpoint and waits for its report, bounded in time', async () => {
    const f = fixture();
    const status = await f.migrations.start(ATLAS, LINUX, 'person');
    expect(status.move).toMatchObject({ phase: 'checkpoint', target: LINUX, by: 'person', deadline: f.now() + MOVE_READINESS_WAIT_MS });
    expect(f.texts().at(-1)).toMatch(/^\[Move · checkpoint · the person moves you to Linux with claude\]/);
    expect(f.texts().at(-1)).toContain('report_move_readiness');
    await f.advance(MOVE_READINESS_WAIT_MS);
    expect(f.migrations.status(ATLAS).move).toMatchObject({ phase: 'failed', failure: 'readiness_timeout' });
    expect(f.created).toEqual([]);
  });

  it('ends the move with the bot\'s reason when it is not ready, and moves nothing', async () => {
    const f = fixture();
    await moveTo(f, LINUX, { ready: false, reason: 'A native subagent is still migrating the database.' });
    expect(f.migrations.status(ATLAS).move).toMatchObject({ phase: 'not_ready', reason: 'A native subagent is still migrating the database.' });
    expect(f.created).toEqual([]);
    expect(f.binding().hostId).toBe('mac');
    // A bot that was not ready may be asked again at once: a refused checkpoint is no move.
    await expect(f.migrations.start(ATLAS, LINUX, 'person')).resolves.toMatchObject({ move: { phase: 'checkpoint' } });
  });

  it('refuses a readiness report when no move waits for one', async () => {
    const f = fixture();
    await expect(f.atlas({ action: 'report_move_readiness', ready: true })).rejects.toThrow(/No move/);
  });
});

describe('the move (M11 to M14)', () => {
  it('waits for the bot\'s turn to end, then moves its main session and keeps who it is', async () => {
    const f = fixture();
    await f.atlas({ action: 'update_board', items: [{ title: 'Parser', status: 'working' }, { title: 'Docs' }] });
    await f.atlas({ action: 'set_routine', name: 'standup', prompt: 'Report.', schedule: { kind: 'daily', time: '09:00' } });
    const inboxId = f.inbox().id, before = structuredClone(f.inbox().inbox!.board), routines = f.inbox().inbox!.routines!.map(routine => routine.name);
    expect(routines).toContain('standup');
    await moveTo(f, LINUX, undefined, { turnKeepsRunning: true });
    await f.advance(2000);
    expect(f.migrations.status(ATLAS).move).toMatchObject({ phase: 'moving' });
    expect(f.created).toEqual([]);
    f.activity.set('mac/atlas-1', 'idle');
    await f.advance(2000); await f.settle();
    expect(f.created).toEqual([{ hostId: 'linux', providerId: 'claude', cwd: '/work/parser', nativeSessionId: 'atlas-2' }]);
    expect(f.rebinds).toEqual(['linux/claude/atlas-2']);
    // The same inbox: its board, routines and history stay; its seat is the new session.
    expect(f.inbox().id).toBe(inboxId);
    expect(f.inbox().members[0]).toMatchObject({ hostId: 'linux', providerId: 'claude', nativeSessionId: 'atlas-2', cwd: '/work/parser' });
    expect(f.inbox().inbox!.board).toEqual(before);
    expect(f.inbox().inbox!.routines!.map(routine => routine.name)).toEqual(routines);
    expect(f.inbox().inbox!.moves).toEqual([{ at: f.now(), from: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'atlas-1' }, to: { hostId: 'linux', providerId: 'claude', nativeSessionId: 'atlas-2' }, by: 'person' }]);
    expect(f.released).toEqual(['mac/atlas-1']);
    const status = f.migrations.status(ATLAS);
    expect(status).toMatchObject({ move: { phase: 'moved' }, current: { hostId: 'linux', providerId: 'claude' }, nextMoveAt: f.now() + MOVE_COOLDOWN_MS });
    expect(status.moves).toHaveLength(1);
  });

  it('opens the new session with its standing instructions, then the handoff note, its board and the gist of its last turns', async () => {
    const f = fixture();
    await f.atlas({ action: 'update_board', items: [{ title: 'Parser', status: 'working' }] });
    await moveTo(f);
    await f.advance(2000); await f.settle();
    const opening = f.texts().find(text => text.startsWith('[Move · you moved here'))!;
    expect(opening.split('\n')[0]).toMatch(/^\[Move · you moved here · Atlas from Mac \(claude\) to Linux \(claude\) at /);
    for (const part of ['Parser half done; tests in parser.test.ts.', 'feat/parser', '- 1. Parser (working)', '- Person: Please build the parser.', '- You: The lexer is done; the parser is next.']) expect(opening).toContain(part);
    const queued = f.inbox().messages.filter(message => message.status === 'queued').map(message => message.text);
    expect(queued.findIndex(text => text.startsWith('[Your standing instructions'))).toBeLessThan(queued.findIndex(text => text.startsWith('[Move · you moved here')));
  });

  it('keeps the bot\'s sub-sessions where they run, and makes the new session their owner', async () => {
    const f = fixture();
    await f.atlas({ action: 'create_sub_session', operationId: 'op-sub', name: 'Lexer', prompt: 'Write the lexer.' });
    const sub = f.state().find(team => team.task)!;
    await moveTo(f);
    await f.advance(2000); await f.settle();
    const after = f.state().find(team => team.id === sub.id)!;
    expect(after.members[0]).toMatchObject({ hostId: sub.members[0]!.hostId, nativeSessionId: sub.members[0]!.nativeSessionId });
    expect(after.members[1]).toMatchObject({ hostId: 'linux', nativeSessionId: f.binding().nativeSessionId });
    expect(f.binding().hostId).toBe('linux');
    expect(after.task!.state).not.toBe('ended');
    expect((await f.atlas({ action: 'get_sub_session_status' })).sub_sessions).toHaveLength(1);
  });

  it('moves to another provider: the new session is a Codex session and the bot is the same', async () => {
    const f = fixture();
    await f.migrations.start(ATLAS, { ...LINUX, providerId: 'codex' }, 'person');
    // The checkpoint was delivered to the Claude session; its record names that session as its target.
    f.deliverAll();
    await f.atlas({ action: 'report_move_readiness', ready: true });
    await f.settle();
    await f.advance(2000); await f.settle();
    expect(f.created[0]).toMatchObject({ hostId: 'linux', providerId: 'codex' });
    expect(f.binding()).toMatchObject({ hostId: 'linux', providerId: 'codex', nativeSessionId: 'atlas-2' });
    expect(f.inbox().members[0]).toMatchObject({ providerId: 'codex' });
    expect(f.migrations.status(ATLAS).moves[0]).toMatchObject({ from: { providerId: 'claude' }, to: { providerId: 'codex' } });
    expect(await f.atlas({ action: 'board' })).toMatchObject({ items: [] });
  });

  it('gives up when the bot\'s last turn does not end in time, and moves nothing', async () => {
    const f = fixture();
    await moveTo(f, LINUX, undefined, { turnKeepsRunning: true });
    for (let waited = 0; waited <= MOVE_IDLE_WAIT_MS; waited += 2000) await f.advance(2000);
    expect(f.migrations.status(ATLAS).move).toMatchObject({ phase: 'failed', failure: 'idle_timeout' });
    expect(f.created).toEqual([]);
  });
});

describe('a move that cannot bind the view (M14)', () => {
  it('puts the inbox and the sub-sessions back, and the bot stays where it was', async () => {
    const f = fixture({ rebindFails: true });
    await f.atlas({ action: 'update_board', items: [{ title: 'Parser' }] });
    await f.atlas({ action: 'create_sub_session', operationId: 'op-sub', name: 'Lexer', prompt: 'Write the lexer.' });
    const inbox = structuredClone(f.inbox()), sub = structuredClone(f.state().find(team => team.task)!);
    await moveTo(f);
    await f.advance(2000); await f.settle();
    expect(f.migrations.status(ATLAS).move).toMatchObject({ phase: 'failed', failure: 'rebind_failed', reason: 'The group changed.' });
    expect(f.inbox().id).toBe(inbox.id);
    expect(f.inbox().members[0]).toMatchObject({ hostId: 'mac', providerId: 'claude', nativeSessionId: 'atlas-1' });
    expect(f.inbox().inbox!.board).toEqual(inbox.inbox!.board);
    expect(f.inbox().inbox!.moves).toBeUndefined();
    expect(f.state().find(team => team.id === sub.id)!.members[1]).toEqual(sub.members[1]);
    expect(f.released).toEqual([]);
  });
});

describe('the cooldown (M15)', () => {
  it('allows one move per bot per hour', async () => {
    const f = fixture();
    await moveTo(f);
    await f.advance(2000); await f.settle();
    await expect(f.migrations.start(ATLAS, { hostId: 'mac', providerId: 'claude', cwd: '/repo' }, 'person')).rejects.toMatchObject({ code: 'move_cooldown' });
    await f.advance(MOVE_COOLDOWN_MS);
    await expect(f.migrations.start(ATLAS, { hostId: 'mac', providerId: 'claude', cwd: '/repo' }, 'person')).resolves.toMatchObject({ move: { phase: 'checkpoint' } });
  });
});

describe('reading the predecessor (M13)', () => {
  it('reads the session it moved from, and the one before across an earlier move, paged and searchable', async () => {
    const f = fixture();
    await moveTo(f);
    await f.advance(2000); await f.settle();
    f.journals.set('linux/atlas-2', [{ role: 'user', text: 'How is the parser?' }, { role: 'assistant', text: 'Parser done on Linux.' }]);
    await f.advance(MOVE_COOLDOWN_MS);
    await moveTo(f, { hostId: 'mac', providerId: 'claude', cwd: '/repo' });
    await f.advance(2000); await f.settle();
    expect(f.binding().nativeSessionId).toBe('atlas-3');
    const last = await f.atlas({ action: 'read_predecessor' });
    expect(last).toMatchObject({ back: 1, moves: 2, predecessor: { host: 'Linux', provider: 'claude' } });
    expect(last.turns.map((turn: { text: string }) => turn.text)).toEqual(['How is the parser?', 'Parser done on Linux.']);
    const first = await f.atlas({ action: 'read_predecessor', back: 2 });
    expect(first.predecessor).toMatchObject({ host: 'Mac' });
    expect(first.turns.map((turn: { role: string }) => turn.role)).toEqual(['person', 'bot']);
    const found = await f.atlas({ action: 'read_predecessor', back: 2, query: 'LEXER' });
    expect(found.turns.map((turn: { text: string }) => turn.text)).toEqual(['The lexer is done; the parser is next.']);
    await expect(f.atlas({ action: 'read_predecessor', back: 3 })).rejects.toThrow(/moved 2 times/);
  });

  it('pages back with the cursor a page gives', async () => {
    const f = fixture();
    f.journals.set('mac/atlas-1', Array.from({ length: 50 }, (_, index) => ({ role: index % 2 ? 'assistant' as const : 'user' as const, text: `turn ${index}` })));
    await moveTo(f);
    await f.advance(2000); await f.settle();
    const page = await f.atlas({ action: 'read_predecessor' });
    expect(page.turns).toHaveLength(40);
    expect(page.older).toEqual({ epoch: 'e1', seq: 10 });
    const older = await f.atlas({ action: 'read_predecessor', before: page.older });
    expect(older.turns.map((turn: { text: string }) => turn.text)).toEqual(Array.from({ length: 10 }, (_, index) => `turn ${index}`));
  });

  it('says a bot that never moved has no predecessor', async () => {
    const f = fixture();
    await expect(f.atlas({ action: 'read_predecessor' })).rejects.toThrow(/never moved/);
  });
});

describe('the target folder (M21 to M25)', () => {
  const OTHER: FolderRepository = { folder: true, repository: { remotes: [{ name: 'origin', repository: 'github.com/orchard/lexer' }], changes: 0 } };
  it('answers the checklist for the target the person picks, with the source folder\'s repository and the branch still to come', async () => {
    const f = fixture();
    const readiness = await f.migrations.check(ATLAS, LINUX);
    expect(readiness.ready).toBe(true);
    expect(Object.fromEntries(readiness.checks.map(check => [check.key, check.state]))).toEqual({ folder: 'pass', repository: 'pass', same_repository: 'pass', branch: 'pending', clean: 'pass', provider: 'pass' });
    // The source is read on the bot's own Host, in the folder of its session; the target is asked with the source's repositories.
    expect(f.folderChecks).toEqual([{ host: 'mac', path: 'session:atlas-1', sources: [] }, { host: 'linux', path: '/work/parser', sources: ['github.com/orchard/parser'] }]);
  });

  it.each([
    ['not the same repository', OTHER, 'other_repository', 'not the same repository'],
    ['not a git repository', { folder: true }, 'not_a_repository', 'not a git repository'],
    ['a folder the target does not open', { folder: false }, 'folder_unavailable', 'does not exist'],
    ['a target that does not answer the check', undefined, 'check_unavailable', 'did not answer'],
  ])('refuses a start to %s, says why, and asks the bot nothing', async (_name, answer, code, words) => {
    const f = fixture();
    f.folders.set('linux:/work/parser', answer as FolderRepository | undefined);
    const refused = f.migrations.start(ATLAS, LINUX, 'person');
    await expect(refused).rejects.toMatchObject({ status: 409, code: 'target_not_ready' });
    await expect(refused).rejects.toThrow(words);
    expect((await f.migrations.check(ATLAS, LINUX)).checks.find(check => check.state === 'fail')).toMatchObject({ code });
    expect(f.migrations.status(ATLAS).move).toBeUndefined();
    expect(f.state().find(team => team.inbox)?.messages ?? []).toEqual([]);
  });

  it('checks the branch again once the bot reports ready, and ends the move as target_not_ready when the target cannot reach it', async () => {
    const f = fixture();
    await f.migrations.start(ATLAS, LINUX, 'person');
    const answer = await f.atlas({ action: 'report_move_readiness', ready: true, handoff: 'Half done.', branch: 'move/atlas' });
    await f.settle();
    expect(answer.message).toContain('cannot reach branch move/atlas');
    expect(f.folderChecks.at(-1)).toMatchObject({ host: 'linux', path: '/work/parser', branch: 'move/atlas' });
    const move = f.migrations.status(ATLAS).move!;
    expect(move).toMatchObject({ phase: 'failed', failure: 'target_not_ready', reason: expect.stringContaining('cannot reach branch move/atlas') });
    expect(move.readiness?.checks.find(check => check.key === 'branch')).toMatchObject({ state: 'fail', code: 'branch_unreachable', branch: 'move/atlas' });
    // Nothing changed: no new session, the bot stays bound where it was, and it may be moved again at once.
    await f.advance(MOVE_IDLE_WAIT_MS);
    expect(f.created).toEqual([]);
    expect(f.binding()).toMatchObject({ hostId: 'mac', nativeSessionId: 'atlas-1' });
    f.pushed.add('move/atlas');
    await expect(f.migrations.start(ATLAS, LINUX, 'person')).resolves.toMatchObject({ move: { phase: 'checkpoint' } });
  });

  it('moves when only a warning stands: local changes in the target folder', async () => {
    const f = fixture();
    f.folders.set('linux:/work/parser', { folder: true, repository: { remotes: [{ name: 'origin', repository: 'github.com/orchard/parser' }], changes: 4 } });
    await moveTo(f);
    await f.advance(2000);
    expect(f.migrations.status(ATLAS).move).toMatchObject({ phase: 'moved' });
    expect(f.migrations.status(ATLAS).move?.readiness?.checks.find(check => check.key === 'clean')).toMatchObject({ state: 'warn', code: 'local_changes', changes: 4 });
  });

  it('runs the same check for the bot\'s proposal and keeps the result with it', async () => {
    const f = fixture();
    f.folders.set('linux:/work/lexer', OTHER);
    const answer = await f.atlas({ action: 'propose_move', host: 'linux', cwd: '/work/lexer', reason: 'Mac is overloaded.' });
    expect(answer.readiness).toMatchObject({ ready: false });
    expect(answer.message).toContain('not the same repository');
    expect(f.migrations.status(ATLAS).proposal?.readiness?.checks.find(check => check.key === 'same_repository')).toMatchObject({ state: 'fail', code: 'other_repository' });
  });
});

describe('a move the bot proposes (M6)', () => {
  it('keeps the proposal for the person, who confirms it; the move is the bot\'s', async () => {
    const f = fixture();
    expect(await f.atlas({ action: 'propose_move', host: 'linux', reason: 'Mac has been overloaded for an hour.' })).toMatchObject({ message: expect.stringContaining('confirm') });
    expect(f.migrations.status(ATLAS).proposal).toMatchObject({ hostId: 'linux', providerId: 'claude', reason: 'Mac has been overloaded for an hour.' });
    const started = await f.migrations.start(ATLAS, LINUX, 'person');
    expect(started.move).toMatchObject({ by: 'bot' });
    expect(started.proposal).toBeUndefined();
    expect(f.texts().at(-1)).toMatch(/the person confirmed your proposal to move to Linux/);
  });

  it('refuses a proposal to a computer the account does not have', async () => {
    const f = fixture();
    await expect(f.atlas({ action: 'propose_move', host: 'nowhere', reason: 'Why not.' })).rejects.toThrow(/No computer/);
  });
});
