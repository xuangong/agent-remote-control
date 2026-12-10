import { describe, expect, it } from 'vitest';
import { BOT_SAID_LIMIT, isBotThread, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { BOT_THREAD_VECTORS, THREAD_BOTS } from '@orchardworks/agent-remote-protocol/testing';
import { botThread, saidOf } from './bot-thread.js';
import { TeamBroker } from './teams.js';
import { committed, detached } from './drafts.js';
import type { SavedTeam } from './team-delivery.js';
import { createTeamRoutes } from './team-routes.js';
import { routeFixture } from './test-utils/route-fixture.js';

describe('the two-party thread read', () => {
  it.each(BOT_THREAD_VECTORS.map(vector => [vector.name, vector] as const))('%s', (_name, vector) => {
    const thread = botThread(vector.inboxes, vector.query);
    expect(thread).toEqual(vector.thread);
    expect(isBotThread(thread)).toBe(true);
  });
  it('answers at most a page of the newest, however many are asked', () => {
    const recent = Array.from({ length: 64 }, (_, index) => ({ id: `m${index.toString(16).padStart(12, '0')}`, from: THREAD_BOTS.asker, hop: 1, operationId: `op${index}`,
      said: { text: `n${index}`, at: 1000 + index } }));
    const thread = botThread([{ botId: THREAD_BOTS.press, recent }], { botId: THREAD_BOTS.asker, limit: 500 });
    expect(thread.messages).toHaveLength(64);
    expect(botThread([{ botId: THREAD_BOTS.press, recent }], { botId: THREAD_BOTS.asker }).messages.map(message => message.text).at(-1)).toBe('n63');
  });
});

describe('what a message keeps of its words', () => {
  it('keeps the words, the time, what it answers and its status, and cuts long words', () => {
    expect(saidOf({ text: '  Done: see the log.  ', replyTo: 'm000000000001', final: true, status: 'done' }, 5)).toEqual({ text: 'Done: see the log.', at: 5, replyTo: 'm000000000001', final: true, status: 'done' });
    expect(saidOf({ text: 'ok', ack: true }, 6)).toEqual({ text: 'ok', at: 6, status: 'ack' });
    const long = saidOf({ text: 'x'.repeat(BOT_SAID_LIMIT + 50) }, 7);
    expect(long.text).toHaveLength(BOT_SAID_LIMIT);
    expect(long.text.endsWith('…')).toBe(true);
  });
});

// Two bots messaging through the broker's real inboxes; the groups and the Host are stubs.
const ids = { chief: 'b_' + '1'.repeat(32), tracker: 'b_' + '2'.repeat(32) };
const group = () => ({ window: { id: 'g', title: 'g', revision: 1, views: [['v1', 'chief'], ['v2', 'tracker']].map(([id, nativeSessionId]) => ({ id, placement: 'primary',
  binding: { hostId: 'mac', providerId: 'claude', nativeSessionId, title: nativeSessionId } })) },
  bots: { rank: 'm', members: { v1: { botId: ids.chief, name: 'Chief' }, v2: { botId: ids.tracker, name: 'Tracker' } } } }) as unknown as WindowGroup;
function broker() {
  let state: SavedTeam[] = [], now = 1_000_000;
  const teams = new TeamBroker({
    resolveSession: (hostId, providerId, nativeSessionId) => ({ controllerId: hostId, providerId, nativeSessionId }),
    read: () => state, now: () => now, assertHost: () => {},
    change: async update => { let result: unknown; state = committed.produce(state, draft => { result = structuredClone(detached(update(draft))); }); return result as never; },
    createSeat: async (_, seat) => ({ ...seat.member, creation: 'ready', activity: 'idle', cwd: '/repo' }),
    tasks: { capable: () => true, assertHost: () => {} },
    assistants: { groups: () => [group()], capable: () => true },
  });
  const say = (who: string, to: string, operationId: string, text: string, extra: Record<string, unknown> = {}) => { now += 1000;
    return teams.hostCall('mac', { action: 'bot_message', owner: { providerId: 'claude', nativeSessionId: who }, operationId, to, text, ...extra } as never) as Promise<{ messageId: string }>; };
  const inboxes = () => state.flatMap(team => team.inbox ? [{ botId: team.inbox.botId, recent: team.inbox.recent ?? [] }] : []);
  return { say, inboxes, state: () => state };
}

describe('the Relay keeps what bots said', () => {
  it('records a message, its acknowledgement and its answer on the receivers\' inboxes, which the read pairs into one thread', async () => {
    const b = broker();
    const asked = await b.say('chief', 'Tracker', 'op1', 'Is the build green?');
    const ack = await b.say('tracker', 'Chief', 'op2', 'Checking.', { replyTo: asked.messageId, status: 'ack' });
    const answer = await b.say('tracker', 'Chief', 'op3', 'Green since 10:02.', { replyTo: asked.messageId, status: 'done' });
    const thread = botThread(b.inboxes(), { botId: ids.chief, with: ids.tracker });
    expect(thread.messages.map(({ id, from, to, text, replyTo, status }) => ({ id, from, to, text, replyTo, status }))).toEqual([
      { id: asked.messageId, from: ids.chief, to: ids.tracker, text: 'Is the build green?', replyTo: undefined, status: undefined },
      { id: ack.messageId, from: ids.tracker, to: ids.chief, text: 'Checking.', replyTo: asked.messageId, status: 'ack' },
      { id: answer.messageId, from: ids.tracker, to: ids.chief, text: 'Green since 10:02.', replyTo: asked.messageId, status: 'done' }]);
    expect(thread.messages[0]).toMatchObject({ urgent: true });
    expect(isBotThread(thread)).toBe(true);
  });
  it('serves the thread to the owner only, and refuses a malformed query', async () => {
    const b = broker();
    await b.say('chief', 'Tracker', 'op1', 'Ping.');
    const run = routeFixture();
    const route = createTeamRoutes({ access: run.access, brokerState: { get teams() { return b.state(); } } as never, teams: {} as never });
    const path = `/v1/remote/bots/${ids.tracker}/messages?with=${ids.chief}`;
    await expect(run.call(route, 'GET', path, undefined, 'guest')).rejects.toMatchObject({ status: 403, code: 'owner_required' });
    await expect(run.call(route, 'GET', path)).resolves.toMatchObject({ status: 200, body: { botId: ids.tracker, with: ids.chief, messages: [{ from: ids.chief, to: ids.tracker, text: 'Ping.' }] } });
    await expect(run.call(route, 'GET', `/v1/remote/bots/${ids.tracker}/messages?before=yesterday`)).rejects.toMatchObject({ status: 400 });
    await expect(run.call(route, 'POST', path, {})).resolves.toMatchObject({ status: 405 });
  });
});
