import { describe, expect, it } from 'vitest';
import { NORMAL_HOLD_MS, URGENT_PER_HOUR, parseTaskInputs, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { TeamBroker } from './teams.js';
import { committed, detached } from './drafts.js';
import type { SavedTeam } from './team-delivery.js';

// A bot's message by priority, through the broker's real inboxes, as the Host polls it. The groups and the Hosts are stubs.
const ids = { chief: 'b_' + '1'.repeat(32), tracker: 'b_' + '2'.repeat(32), scribe: 'b_' + '3'.repeat(32), runner: 'b_' + '4'.repeat(32) };
const group = () => ({ window: { id: 'g', title: 'g', revision: 1, views: [['v1', 'chief'], ['v2', 'tracker'], ['v3', 'scribe'], ['v4', 'runner']].map(([id, nativeSessionId]) => ({ id, placement: 'primary',
  binding: { hostId: 'mac', providerId: 'claude', nativeSessionId, title: nativeSessionId } })) },
  bots: { rank: 'm', members: { v1: { botId: ids.chief, name: 'Chief' }, v2: { botId: ids.tracker, name: 'Tracker' },
    v3: { botId: ids.scribe, name: 'Scribe' }, v4: { botId: ids.runner, name: 'Runner', chief: ids.chief } } } }) as unknown as WindowGroup;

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
  const say = (who: string, to: string, operationId: string, extra: Record<string, unknown> = {}) => broker.hostCall('mac', { action: 'bot_message', owner: { providerId: 'claude', nativeSessionId: who }, operationId, to, text: `Message ${operationId}.`, ...extra } as never) as Promise<Record<string, unknown>>;
  const board = (items: Array<Record<string, unknown>>) => broker.hostCall('mac', { action: 'update_board', owner: { providerId: 'claude', nativeSessionId: 'chief' }, items } as never);
  /** What the Host is given for Tracker's inbox when it polls. */
  const polled = async () => {
    const teams = await broker.hostCall('mac', { action: 'poll' } as never) as Array<{ inbox?: { botId: string }; messages: Array<{ text: string; status: string; priority?: string }> }>;
    return teams.find(team => team.inbox?.botId === ids.tracker)?.messages.filter(message => message.status === 'queued').map(message => message.text.split('\n')[0]!) ?? [];
  };
  /** Tracker took everything queued for it (its standing instructions among them). */
  const read = () => { state = committed.produce(state, draft => { for (const team of draft) for (const message of team.messages) if (message.status === 'queued') { message.status = 'accepted'; message.acceptance = 'handled'; } }); };
  /** Tracker's inbox exists and holds nothing yet. */
  const ready = async () => { await send('hello', { priority: 'urgent' }); read(); };
  const host = (call: Record<string, unknown>) => broker.hostCall('mac', call as never);
  const list = () => broker.hostCall('mac', { action: 'list_bots', owner: { providerId: 'claude', nativeSessionId: 'chief' } } as never);
  return { send, say, board, polled, ready, host, list, advance: (ms: number) => { now += ms; }, state: () => state };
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


  it('sends the eleventh urgent message of an hour to one bot as normal, and says so', async () => {
    const f = fixture(); await f.ready();
    for (let n = 1; n < URGENT_PER_HOUR; n++) expect(await f.send(`u${n}`, { priority: 'urgent' })).toMatchObject({ priority: 'urgent' });
    expect(await f.send('u-over', { priority: 'urgent' })).toMatchObject({ priority: 'normal', reason: expect.stringContaining('urgent limit') });
    f.advance(60 * 60_000);
    expect(await f.send('u-later', { priority: 'urgent' })).toMatchObject({ priority: 'urgent' });
  });

  it('parses the urgent frame the receiver reads', async () => {
    const f = fixture();
    await f.send('u1', { priority: 'urgent' });
    const inbox = f.state().find(team => team.inbox?.botId === ids.tracker)!;
    const text = inbox.messages.find(message => message.text.startsWith('[Message from Chief'))!.text;
    expect(parseTaskInputs(text)).toEqual([expect.objectContaining({ kind: 'assistant', urgent: true })]);
  });
});

describe('a message that names no priority (operating model 2.4: urgent and steered by default)', () => {
  it('goes urgent, joins the receiver\'s running turn (steer) and is given to the Host at once', async () => {
    const f = fixture(); await f.ready();
    expect(await f.send('plain')).toMatchObject({ outcome: 'delivered', priority: 'urgent' });
    expect((await f.polled()).some(line => line.startsWith('[Message from Chief'))).toBe(true);
    const message = f.state().find(team => team.inbox?.botId === ids.tracker)!.messages.find(item => item.text.includes('Message plain.'));
    expect(message).toMatchObject({ priority: 'urgent', steer: true });
  });
  it('waits for the receiver\'s next turn, without steer, only when the sender marks it normal (the tool\'s not_urgent)', async () => {
    const f = fixture(); await f.ready();
    expect(await f.send('fyi', { priority: 'normal' })).toMatchObject({ priority: 'normal' });
    expect(f.state().find(team => team.inbox?.botId === ids.tracker)!.messages.find(item => item.text.includes('Message fyi.'))).not.toHaveProperty('steer');
  });
  it('gives an ack no priority and no steer, even from the chief', async () => {
    const f = fixture();
    expect(await f.say('chief', 'Runner', 'thanks', { status: 'ack' })).not.toHaveProperty('priority');
  });
});

describe('the urgent limit catches runaway loops only (operating model 2.4)', () => {
  it('never counts a chief\'s messages to its staff', async () => {
    const f = fixture();
    for (let n = 0; n <= URGENT_PER_HOUR + 2; n++) expect(await f.say('chief', 'Runner', `c${n}`)).toMatchObject({ priority: 'urgent' });
  });
  it('never counts replies', async () => {
    const f = fixture();
    for (let n = 0; n <= URGENT_PER_HOUR + 1; n++) {
      const asked = await f.say('scribe', 'Chief', `q${n}`, { priority: 'normal' });
      expect(await f.say('chief', 'Scribe', `a${n}`, { replyTo: asked.messageId })).toMatchObject({ priority: 'urgent' });
    }
  });
  it('counts the rest per item, so a busy exchange about one item leaves another urgent', async () => {
    const f = fixture();
    // Scribe is not Chief's staff, so Chief's messages to it count.
    await f.board([{ title: 'Run the gate', assignee: 'Scribe', status: 'working' }, { title: 'Write the notes', assignee: 'Scribe', status: 'working' }]);
    for (let n = 1; n <= URGENT_PER_HOUR; n++) expect(await f.say('chief', 'Scribe', `g${n}`, { item: 1 })).toMatchObject({ priority: 'urgent' });
    expect(await f.say('chief', 'Scribe', 'g-over', { item: 1 })).toMatchObject({ priority: 'normal', reason: expect.stringContaining('urgent limit') });
    expect(await f.say('chief', 'Scribe', 'n1', { item: 2 })).toMatchObject({ priority: 'urgent' });
  });
});

describe('read receipts (operating model 2.4)', () => {
  /** The Host claims and settles one queued message of Tracker's inbox as its session took it. */
  const take = async (f: ReturnType<typeof fixture>, text: string, acceptance: 'started' | 'queued' | 'handled' | undefined, outcome: 'accepted' | 'rejected' = 'accepted') => {
    const inbox = f.state().find(team => team.inbox?.botId === ids.tracker)!, message = inbox.messages.find(item => item.text.includes(text))!, memberId = inbox.members[0]!.id;
    const call = (extra: Record<string, unknown>) => f.host({ teamId: inbox.id, memberId, messageId: message.id, ...extra });
    await call({ action: 'claim', expectedNativeSessionId: 'tracker' });
    await call({ action: 'settle', outcome, ...(acceptance ? { acceptance } : {}) });
  };
  const mine = async (f: ReturnType<typeof fixture>) => ((await f.list()) as { bots: Array<{ name: string; your_messages?: unknown[] }> }).bots.find(bot => bot.name === 'Tracker')?.your_messages;

  it('show the sender whether its message was delivered, seen inside the running turn or by a new one, and answered', async () => {
    const f = fixture();
    const steered = await f.send('s1'), started = await f.send('s2'), queued = await f.send('s3');
    await take(f, 'Message s1.', 'handled'); await take(f, 'Message s2.', 'started'); await take(f, 'Message s3.', 'queued');
    await f.say('tracker', 'Chief', 'reply', { replyTo: steered.messageId });
    expect(await mine(f)).toEqual([
      { id: steered.messageId, sent: expect.any(String), priority: 'urgent', delivered: expect.any(String), seen: expect.any(String), seen_in: 'running turn', answered: true },
      { id: started.messageId, sent: expect.any(String), priority: 'urgent', delivered: expect.any(String), seen: expect.any(String), seen_in: 'new turn' },
      { id: queued.messageId, sent: expect.any(String), priority: 'urgent', delivered: expect.any(String) }]);
  });
  it('clear when the Host could not give the message to the session', async () => {
    const f = fixture();
    const sent = await f.send('r1');
    await take(f, 'Message r1.', undefined, 'rejected');
    expect(await mine(f)).toEqual([{ id: sent.messageId, sent: expect.any(String), priority: 'urgent' }]);
  });
});
