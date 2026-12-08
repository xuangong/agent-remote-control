import { describe, expect, it } from 'vitest';
import { NORMAL_HOLD_MS, URGENT_PER_HOUR, parseTaskInputs, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { TeamBroker } from './teams.js';
import { committed, detached } from './drafts.js';
import type { SavedTeam } from './team-delivery.js';

// A bot's message by priority, through the broker's real inboxes, as the Host polls it. The groups and the Hosts are stubs.
const ids = { chief: 'b_' + '1'.repeat(32), tracker: 'b_' + '2'.repeat(32) };
const group = () => ({ window: { id: 'g', title: 'g', revision: 1, views: [['v1', 'chief'], ['v2', 'tracker']].map(([id, nativeSessionId]) => ({ id, placement: 'primary',
  binding: { hostId: 'mac', providerId: 'claude', nativeSessionId, title: nativeSessionId } })) },
  bots: { rank: 'm', members: { v1: { botId: ids.chief, name: 'Chief' }, v2: { botId: ids.tracker, name: 'Tracker' } } } }) as unknown as WindowGroup;

function fixture() {
  let state: SavedTeam[] = [], now = 1_000_000;
  const broker = new TeamBroker({
    resolveSession: (hostId, providerId, nativeSessionId) => ({ controllerId: hostId, providerId, nativeSessionId }),
    read: () => state, now: () => now, assertHost: () => {},
    change: async update => { let result: unknown; state = committed.produce(state, draft => { result = structuredClone(detached(update(draft))); }); return result as never; },
    createSeat: async (_, seat) => ({ ...seat.member, creation: 'ready', activity: 'idle', cwd: '/repo' }),
    tasks: { capable: () => true, assertHost: () => {} },
    assistants: { groups: () => [group()], capable: () => true },
  });
  const send = (operationId: string, extra: Record<string, unknown> = {}) => broker.hostCall('mac', { action: 'bot_message', owner: { providerId: 'claude', nativeSessionId: 'chief' }, operationId, to: 'Tracker', text: `Message ${operationId}.`, ...extra } as never) as Promise<Record<string, unknown>>;
  /** What the Host is given for Tracker's inbox when it polls. */
  const polled = async () => {
    const teams = await broker.hostCall('mac', { action: 'poll' } as never) as Array<{ inbox?: { botId: string }; messages: Array<{ text: string; status: string; priority?: string }> }>;
    return teams.find(team => team.inbox?.botId === ids.tracker)?.messages.filter(message => message.status === 'queued').map(message => message.text.split('\n')[0]!) ?? [];
  };
  /** Tracker took everything queued for it (its standing instructions among them). */
  const read = () => { state = committed.produce(state, draft => { for (const team of draft) for (const message of team.messages) if (message.status === 'queued') { message.status = 'accepted'; message.acceptance = 'handled'; } }); };
  /** Tracker's inbox exists and holds nothing yet. */
  const ready = async () => { await send('hello', { priority: 'urgent' }); read(); };
  return { send, polled, ready, advance: (ms: number) => { now += ms; }, state: () => state };
}

describe('message priority', () => {
  it('gives the Host an urgent message at once, marked urgent, and keeps a normal one back until the receiver\'s next input', async () => {
    const f = fixture(); await f.ready();
    await f.send('n1', { priority: 'normal' });
    expect(await f.polled()).toEqual([]);
    await f.send('u1', { priority: 'urgent' });
    const given = await f.polled();
    expect(given.filter(line => line.startsWith('[Message from Chief'))).toHaveLength(2);
    expect(given.find(line => line.endsWith('· urgent]'))).toBeDefined();
  });

  it('gives a normal message by itself after 30 minutes', async () => {
    const f = fixture(); await f.ready();
    await f.send('n1', { priority: 'normal' });
    f.advance(NORMAL_HOLD_MS - 1);
    expect((await f.polled()).some(line => line.startsWith('[Message from Chief'))).toBe(false);
    f.advance(1);
    expect((await f.polled()).some(line => line.startsWith('[Message from Chief'))).toBe(true);
  });

  it('delivers a message without a priority (a Controller before priorities) as it always did', async () => {
    const f = fixture();
    await f.send('old');
    expect((await f.polled()).some(line => line.startsWith('[Message from Chief'))).toBe(true);
  });

  it('sends the eleventh urgent message of an hour to one bot as normal, and says so', async () => {
    const f = fixture(); await f.ready();
    for (let n = 1; n < URGENT_PER_HOUR; n++) expect(await f.send(`u${n}`, { priority: 'urgent' })).not.toHaveProperty('priority');
    expect(await f.send('u-over', { priority: 'urgent' })).toMatchObject({ priority: 'normal', reason: expect.stringContaining('urgent limit') });
    f.advance(60 * 60_000);
    expect(await f.send('u-later', { priority: 'urgent' })).not.toHaveProperty('priority');
  });

  it('parses the urgent frame the receiver reads', async () => {
    const f = fixture();
    await f.send('u1', { priority: 'urgent' });
    const inbox = f.state().find(team => team.inbox?.botId === ids.tracker)!;
    const text = inbox.messages.find(message => message.text.startsWith('[Message from Chief'))!.text;
    expect(parseTaskInputs(text)).toEqual([expect.objectContaining({ kind: 'assistant', urgent: true })]);
  });
});
