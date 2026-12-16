import { describe, expect, it } from 'vitest';
import type { WindowGroup } from '@orchardworks/agent-remote-protocol';
import { TeamBroker } from './teams.js';
import type { SavedTeam } from './team-delivery.js';
import { committed, detached } from './drafts.js';
import { NOT_RESPONDING_AFTER_MS } from './peer-status.js';

// What a bot reads of another bot: its availability, how long, and the input waiting. Groups and Hosts are stubs; the broker and inboxes are real.
const ids = { chief: 'b_' + '1'.repeat(32), tracker: 'b_' + '2'.repeat(32), scribe: 'b_' + '3'.repeat(32) };
const group = () => ({ window: { id: 'g', title: 'g', revision: 1, views: [['v1', 'chief', 'mac'], ['v2', 'tracker', 'mac'], ['v3', 'scribe', 'lab']].map(([id, nativeSessionId, hostId]) => ({ id, placement: 'primary',
  binding: { hostId, providerId: 'claude', nativeSessionId, title: nativeSessionId } })) },
  bots: { rank: 'm', members: { v1: { botId: ids.chief, name: 'Chief' }, v2: { botId: ids.tracker, name: 'Tracker' }, v3: { botId: ids.scribe, name: 'Scribe' } } } }) as unknown as WindowGroup;

/** A bot's first message arrives with its standing instructions, so two inputs wait for it. */
function fixture() {
  let state: SavedTeam[] = [], now = 1_000_000;
  const offline = new Map<string, number>(), uninstalled = new Map<string, number>();
  const recorded = new Map<string, { state: string; reason?: string }>(), residency = new Map<string, { resident: boolean; openFailure?: string }>(), providers = new Map<string, boolean>();
  const groups = [group()];
  const broker = new TeamBroker({
    resolveSession: (hostId, providerId, nativeSessionId) => ({ controllerId: hostId, providerId, nativeSessionId }),
    read: () => state, now: () => now, assertHost: () => {},
    change: async update => { let result: unknown; state = committed.produce(state, draft => { result = structuredClone(detached(update(draft))); }); return result as never; },
    createSeat: async (_, seat) => ({ ...seat.member, creation: 'ready', activity: 'idle', cwd: '/repo' }),
    tasks: { capable: () => true, assertHost: () => {} },
    assistants: { groups: () => groups, capable: () => true, presence: botKey => recorded.get(botKey), residency: (hostId, _provider, nativeSessionId) => residency.get(`${hostId}:${nativeSessionId}`), providerAvailable: (hostId, providerId) => providers.get(`${hostId}:${providerId}`), host: hostId => uninstalled.has(hostId) ? { online: false, uninstalledAt: uninstalled.get(hostId)! } : offline.has(hostId) ? { online: false, offlineSince: offline.get(hostId)! } : { online: true } },
  });
  const as = (nativeSessionId: string) => ({ providerId: 'claude', nativeSessionId });
  const call = (who: string, action: Record<string, unknown>) => broker.hostCall('mac', { ...action, owner: as(who) } as never) as Promise<any>;
  const peer = async (id: string, from = 'chief') => ((await call(from, { action: 'list_bots' })).bots as Array<Record<string, unknown>>).find(bot => bot.id === id)!;
  const inbox = (botId: string) => state.find(team => team.inbox?.botId === botId)!;
  const presence = (botId: string, activity: 'idle' | 'busy', interaction?: string, stepForMs?: number) => { const team = inbox(botId);
    return broker.hostCall('mac', { action: 'presence', teamId: team.id, memberId: team.members[0]!.id, activity, ...(interaction ? { interaction } : {}), ...(stepForMs === undefined ? {} : { stepForMs }) } as never); };
  let sent = 0;
  const say = (to: string) => call('chief', { action: 'bot_message', operationId: `op-${++sent}`, to, text: 'Hello.' });
  return { recorded, residency, providers, broker, call, peer, inbox, presence, say, advance: (ms: number) => { now += ms; }, goOffline: (host: string) => { offline.set(host, now); }, uninstall: (host: string) => { uninstalled.set(host, now); }, state: () => state };
}

describe('presence in list_bots and read_bot', () => {
  it('lists the bot\'s current presence with its reason beside its status, and leaves it out while nothing is known', async () => {
    const f = fixture();
    expect(await f.peer(ids.tracker)).not.toHaveProperty('presence');
    f.recorded.set(ids.tracker, { state: 'offline', reason: 'provider_unavailable' });
    expect(await f.peer(ids.tracker)).toMatchObject({ presence: { state: 'offline', reason: 'provider_unavailable' } });
    f.recorded.set(ids.tracker, { state: 'dormant' });
    expect((await f.peer(ids.tracker)).presence).toEqual({ state: 'dormant' });
  });
  it('gives read_bot the same presence and status as list_bots', async () => {
    const f = fixture();
    f.recorded.set(ids.tracker, { state: 'dormant' }); f.residency.set('mac:tracker', { resident: false });
    const read = await f.call('chief', { action: 'bot_session', bot: ids.tracker });
    const listed = await f.peer(ids.tracker);
    expect(read).toMatchObject({ status: 'dormant', presence: { state: 'dormant' } });
    expect({ status: read.status, presence: read.presence }).toEqual({ status: listed.status, presence: listed.presence });
  });
  it('never carries history', async () => {
    const f = fixture(); f.recorded.set(ids.tracker, { state: 'online' });
    expect(Object.keys(await f.peer(ids.tracker))).not.toContain('history');
  });
  it('lists a bot whose runtime is not open on its Host as dormant, and as available once it is open (and when the Host says nothing)', async () => {
    const f = fixture();
    expect(await f.peer(ids.tracker)).toMatchObject({ status: 'available' });
    f.residency.set('mac:tracker', { resident: false });
    expect(await f.peer(ids.tracker)).toMatchObject({ status: 'dormant' });
    f.residency.set('mac:tracker', { resident: true });
    expect(await f.peer(ids.tracker)).toMatchObject({ status: 'available' });
  });
  it('lists a bot whose provider the Host lost as offline with the reason, and back once it is found', async () => {
    const f = fixture();
    f.providers.set('mac:claude', false);
    expect(await f.peer(ids.tracker)).toMatchObject({ status: 'offline', reason: 'provider_unavailable' });
    f.providers.set('mac:claude', true);
    expect(await f.peer(ids.tracker)).toMatchObject({ status: 'available' });
  });
  it('lists a bot whose session cannot be opened as offline with the failure code, until an open works', async () => {
    const f = fixture();
    f.residency.set('mac:tracker', { resident: false, openFailure: 'native_unresponsive' });
    expect(await f.peer(ids.tracker)).toMatchObject({ status: 'offline', reason: 'native_unresponsive' });
    f.residency.set('mac:tracker', { resident: true });
    expect(await f.peer(ids.tracker)).toMatchObject({ status: 'available' });
  });
});

describe('peer status in list_bots', () => {
  it('shows an idle bot with nothing waiting as available', async () => {
    const f = fixture();
    expect(await f.peer(ids.tracker)).toMatchObject({ status: 'available', queued_input: 0 });
  });

  it('shows a running turn with how long it has run', async () => {
    const f = fixture();
    await f.say('Tracker'); await f.presence(ids.tracker, 'busy'); f.advance(100_000);
    expect(await f.peer(ids.tracker)).toMatchObject({ status: 'working', for: '1 min', queued_input: 2 });
  });

  it('reminds once at 30s, requires handoff at 60s and records one violation strictly after 120s, excluding approvals', async () => {
    const f = fixture();
    await f.say('Tracker');
    const poll = async (ms: number, waiting?: string) => { f.advance(ms); await f.presence(ids.tracker, 'busy', waiting, 0); };
    const notes = () => f.inbox(ids.tracker).messages.filter(m => m.text.startsWith('[Busy in main session'));
    const violations = () => f.inbox(ids.tracker).inbox!.busyViolations ?? [];
    await poll(0, 'Approve?'); await poll(150_000, 'Approve?');
    await poll(0); await poll(29_999);
    expect(notes()).toHaveLength(0);
    await poll(1); await poll(29_999);
    expect(notes().map(m => m.text)).toEqual([expect.stringContaining('30 seconds')]);
    await poll(1); await poll(60_000);
    expect(notes().map(m => m.text)).toEqual([expect.stringContaining('30 seconds'), expect.stringContaining('60 seconds')]);
    expect(violations()).toEqual([]);
    await poll(1); await poll(5000);
    expect(violations()).toHaveLength(1);
  });

  it('shows a main session busy too long, one step over 2 min or one turn over 10 min, and escalates in that turn (operating model 2.5)', async () => {
    const f = fixture();
    const notes = () => f.inbox(ids.tracker).messages.filter(message => message.text.startsWith('[Busy in main session'));
    await f.say('Tracker'); await f.presence(ids.tracker, 'busy', undefined, 0);
    // Steps that keep moving: the turn is long only after 10 min.
    for (let minute = 1; minute <= 9; minute++) { f.advance(60_000); await f.presence(ids.tracker, 'busy', undefined, 30_000); }
    expect(await f.peer(ids.tracker)).toMatchObject({ status: 'working' });
    expect(notes()).toHaveLength(1);
    f.advance(61_000); await f.presence(ids.tracker, 'busy', undefined, 30_000);
    expect(await f.peer(ids.tracker)).toMatchObject({ status: 'busy in main session', for: '10 min', step: '30 s' });
    expect(notes()).toEqual([expect.objectContaining({ steer: true, text: expect.stringContaining('60 seconds') })]);
    // Once per turn: the next report says nothing again; a new turn may be told again.
    f.advance(60_000); await f.presence(ids.tracker, 'busy', undefined, 90_000);
    expect(notes()).toHaveLength(1);
    await f.presence(ids.tracker, 'idle');
    expect(await f.peer(ids.tracker)).toMatchObject({ status: expect.not.stringMatching(/busy/) });
    await f.presence(ids.tracker, 'busy', undefined, 0); f.advance(130_000); await f.presence(ids.tracker, 'busy', undefined, 130_000);
    expect(await f.peer(ids.tracker)).toMatchObject({ status: 'busy in main session', step: '2 min' });
    expect(notes()).toHaveLength(2);
  });

  it('shows a pending approval as waiting on the person, until it is answered', async () => {
    const f = fixture();
    await f.say('Tracker'); await f.presence(ids.tracker, 'busy', 'Allow rm -rf build?');
    expect(await f.peer(ids.tracker)).toMatchObject({ status: 'waiting on the person' });
    await f.presence(ids.tracker, 'busy');
    expect(await f.peer(ids.tracker)).toMatchObject({ status: 'working' });
  });

  it('shows a paused bot, whether the person paused the bot or its unattended work', async () => {
    const f = fixture();
    await f.say('Tracker'); await f.say('Scribe');
    await f.broker.chainAction({ action: 'pause_bot', botId: ids.tracker });
    await f.broker.chainAction({ action: 'set_unattended', patch: { bots: { [ids.scribe]: { paused: true } } } } as never);
    expect(await f.peer(ids.tracker)).toMatchObject({ status: 'paused' });
    expect(await f.peer(ids.scribe)).toMatchObject({ status: 'paused' });
    await f.broker.chainAction({ action: 'resume_bot', botId: ids.tracker });
    expect(await f.peer(ids.tracker)).toMatchObject({ status: 'available' });
  });

  it('shows a bot on an offline Host with since when', async () => {
    const f = fixture();
    await f.say('Scribe'); f.goOffline('lab'); f.advance(3 * 3_600_000);
    expect(await f.peer(ids.scribe)).toMatchObject({ status: 'offline', for: '3 h', queued_input: 2 });
  });

  it('reports a bot on an uninstalled Host as uninstalled, not offline, so no bot waits on it', async () => {
    const f = fixture();
    await f.say('Scribe'); f.goOffline('lab'); f.advance(3_600_000); f.uninstall('lab'); f.advance(2 * 3_600_000);
    expect(await f.peer(ids.scribe)).toMatchObject({ status: 'uninstalled', for: '2 h', queued_input: 2 });
  });

  it('shows input that was not picked up within the bound as not responding', async () => {
    const f = fixture();
    await f.say('Tracker'); await f.presence(ids.tracker, 'idle'); f.advance(NOT_RESPONDING_AFTER_MS - 1);
    expect(await f.peer(ids.tracker)).toMatchObject({ status: 'available' });
    f.advance(1);
    expect(await f.peer(ids.tracker)).toMatchObject({ status: 'not responding', queued_input: 2 });
  });

  it('gives the same status to read_bot', async () => {
    const f = fixture();
    await f.say('Tracker'); await f.presence(ids.tracker, 'busy'); f.advance(60_000);
    expect(await f.call('chief', { action: 'bot_session', bot: 'Tracker' })).toMatchObject({ nativeSessionId: 'tracker', status: 'working', for: '1 min', queued_input: 2 });
  });
});
