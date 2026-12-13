// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { decodePushReminder, type SessionActivityState, type SessionReads, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import type { PushMessage, PushOutcome } from './push-sender.js';
import { badgeCount, createPushReminders, reminderText, type ReminderState } from './push-reminders.js';
import { createSessionPresence } from './session-presence.js';
import type { SavedPushSubscription } from '../state.js';

// The Relay's reminders over stub ports: the account's states, groups and devices are set by the test, and the sender records what
// it was asked to push. The decision itself is decidePush's table; this checks what the Relay feeds it and what it sends.
const KEYS = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
const NOW = 1_790_000_000_000;
const session = (nativeSessionId: string) => ({ hostId: 'host', providerId: 'codex', nativeSessionId });
const subscription = (device: string, extra: Partial<SavedPushSubscription> = {}): SavedPushSubscription =>
  ({ subject: 'alice', device, endpoint: `https://fcm.googleapis.com/fcm/send/${device}`, keys: KEYS, locale: 'en', createdAt: 1, updatedAt: 1, ...extra });
const group = (id: string, views: Array<[string, string]>, bots?: WindowGroup['bots'], presentation?: WindowGroup['presentation']): WindowGroup => ({
  window: { id, title: id, revision: 1, views: views.map(([viewId, nativeSessionId]) => ({ id: viewId, placement: 'primary', binding: { ...session(nativeSessionId), title: nativeSessionId } })) } as unknown as WindowGroup['window'],
  ...(bots ? { bots } : {}), ...(presentation ? { presentation } : {}) });

function relay(options: { groups?: WindowGroup[]; devices?: SavedPushSubscription[]; signedOut?: string[]; reads?: SessionReads } = {}) {
  let states: ReminderState[] = [];
  const pushed: Array<{ endpoint: string; message: PushMessage }> = [];
  const presence = createSessionPresence();
  const devices = options.devices ?? [subscription('phone')];
  const reminders = createPushReminders({
    sender: { deliver: async (target, message): Promise<PushOutcome> => { pushed.push({ endpoint: target.endpoint, message }); return { status: 'sent' }; } },
    subscriptions: { subjects: () => devices.length ? ['alice'] : [], list: subject => devices.filter(item => item.subject === subject) },
    presence, states: () => states, groups: () => options.groups ?? [group('g1', [['v1', 's1'], ['v2', 's2']], { rank: 'm', members: { v1: { name: 'Chief' } } })],
    reads: () => options.reads ?? { reads: [] }, signedIn: (_subject, device) => !options.signedOut?.includes(device), now: () => NOW,
  });
  return {
    reminders, pushed, presence,
    /** A report of the account's states; each entry's number is when the Relay saw that state change, then its latest reply's facts. */
    report(entries: Array<[string, SessionActivityState, number?, { replyAt: number; preview: string }?]>) {
      states = entries.map(([id, state, changedAt, reply]) => ({ ...session(id), state, changedAt: changedAt ?? 0, ...reply }));
      return reminders.observe();
    },
    payloads: () => pushed.map(item => decodePushReminder(item.message.payload)),
  };
}

describe('what the Relay pushes', () => {
  it('pushes a needs-you reminder with the assistant\'s name, its address, the session\'s tag and the decision\'s time', async () => {
    const r = relay();
    expect(r.report([['s1', 'running']])).toEqual([]);
    expect(r.report([['s1', 'waiting']])).toEqual([{ subject: 'alice', session: session('s1'), kind: 'needs_you', devices: ['phone'] }]);
    await r.reminders.settled();
    expect(r.pushed).toHaveLength(1);
    const [{ message }] = r.pushed;
    const payload = r.payloads()[0]!;
    expect(payload).toEqual({ v: 1, kind: 'needs_you', name: 'Chief', locale: 'en', url: '/?mode=bot&section=g1&bot=v1', tag: payload.tag, at: NOW, badge: 1 });
    expect(message).toMatchObject({ topic: payload.tag, ttlSeconds: 86_400, urgency: 'high' });
    expect(message.payload).not.toMatch(/s1|codex|host/);
  });

  it('pushes a finished turn at normal urgency, and an unnamed assistant by the name every device calls it, in the device\'s language', async () => {
    const r = relay({ devices: [subscription('phone', { locale: 'zh' }), subscription('desk')] });
    r.report([['s2', 'running']]);
    r.report([['s2', 'idle']]);
    await r.reminders.settled();
    expect(r.payloads().map(payload => [payload?.kind, payload?.locale])).toEqual([['finished', 'zh'], ['finished', 'en']]);
    const [chinese, english] = r.payloads().map(payload => payload!.name);
    expect(chinese).not.toBe(english);
    expect(r.pushed.map(item => item.message.urgency)).toEqual(['normal', 'normal']);
    expect(r.pushed[0]!.message.ttlSeconds).toBe(6 * 3600);
  });

  it('pushes nothing on the first sight of an account, for a session in no group, or for a change worth no reminder', async () => {
    const r = relay();
    expect(r.report([['s1', 'waiting'], ['s9', 'running']])).toEqual([]);
    expect(r.report([['s1', 'running'], ['s9', 'waiting']])).toEqual([]);
    expect(r.report([['s1', 'failed']])).toEqual([]);
    await r.reminders.settled();
    expect(r.pushed).toEqual([]);
  });

  it('pushes nothing while a visible page of the account shows the session, and again once it stops showing it', () => {
    const r = relay();
    r.report([['s1', 'running']]);
    let inUse = true;
    const release = r.presence.add('alice', session('s1'), () => inUse);
    expect(r.report([['s1', 'waiting', 1]])).toEqual([]);
    r.report([['s1', 'running', 2]]);
    inUse = false;
    expect(r.report([['s1', 'waiting', 3]])).toHaveLength(1);
    release();
    r.report([['s1', 'running', 4]]);
    expect(r.report([['s1', 'waiting', 5]])).toHaveLength(1);
    // Another account's page does not count.
    r.presence.add('bob', session('s1'), () => true);
    r.report([['s1', 'running', 6]]);
    expect(r.report([['s1', 'waiting', 7]])).toHaveLength(1);
  });

  it('pushes one reminder per session and state, and keeps a session\'s last state while it is not reported', () => {
    const r = relay();
    r.report([['s1', 'running', 1]]);
    expect(r.report([['s1', 'waiting', 2]])).toHaveLength(1);
    // The same report seen again, and a Host that goes away and comes back in the same state: no news.
    expect(r.report([['s1', 'waiting', 2]])).toEqual([]);
    expect(r.report([])).toEqual([]);
    expect(r.report([['s1', 'waiting', 2]])).toEqual([]);
    // A second need in the same turn is a new state, and needs the person again.
    r.report([['s1', 'running', 3]]);
    expect(r.report([['s1', 'waiting', 4]])).toHaveLength(1);
  });

  it('follows the group\'s and the chat\'s settings and the devices\' own', () => {
    const muted = relay({ groups: [group('g1', [['v1', 's1']], { rank: 'm', members: { v1: { muted: true } } })] });
    muted.report([['s1', 'running']]);
    expect(muted.report([['s1', 'waiting']])).toEqual([]);
    const needsOnly = relay({ groups: [group('g1', [['v1', 's1']], { rank: 'm', members: {}, notifications: 'needs_you' })] });
    needsOnly.report([['s1', 'running']]);
    expect(needsOnly.report([['s1', 'idle']])).toEqual([]);
    const devices = relay({ devices: [subscription('phone', { paused: true }), subscription('desk'), subscription('old')], signedOut: ['old'] });
    devices.report([['s1', 'running']]);
    expect(devices.report([['s1', 'waiting']])[0]?.devices).toEqual(['desk']);
  });

  it('names a session by its view in a group shown in Bot mode before one hidden there', async () => {
    const r = relay({ groups: [group('hidden', [['h1', 's1']], { rank: 'a', members: { h1: { name: 'Hidden' } } }, { bots: false }), group('shown', [['v1', 's1']], { rank: 'b', members: { v1: { name: 'Shown' } } })] });
    r.report([['s1', 'running']]);
    r.report([['s1', 'waiting']]);
    await r.reminders.settled();
    expect(r.payloads()[0]).toMatchObject({ name: 'Shown', url: '/?mode=bot&section=shown&bot=v1' });
  });
});

describe('needs-you reminders grouped by chief', () => {
  const team = () => [group('g1', [['v1', 's1'], ['v2', 's2'], ['v3', 's3']], { rank: 'm', members: {
    v1: { name: 'Chief', botId: 'bot_chief' }, v2: { name: 'Reviewer', botId: 'bot_rev', chief: 'bot_chief' }, v3: { name: 'Solo', botId: 'bot_solo' } } })];

  it('sends a staff bot\'s need under its chief\'s tag, naming the chief and the bot, and opening the bot\'s chat', async () => {
    const r = relay({ groups: team() });
    r.report([['s1', 'running', 1], ['s2', 'running', 1]]);
    r.report([['s1', 'waiting', 2]]);
    r.report([['s1', 'waiting', 2], ['s2', 'waiting', 3]]);
    await r.reminders.settled();
    const [own, staff] = r.payloads();
    expect(own).toMatchObject({ name: 'Chief', url: '/?mode=bot&section=g1&bot=v1' });
    expect(own!.member).toBeUndefined();
    expect(staff).toMatchObject({ kind: 'needs_you', name: 'Chief', member: 'Reviewer', url: '/?mode=bot&section=g1&bot=v2', tag: own!.tag });
    expect(r.pushed[1]!.message.topic).toBe(own!.tag);
  });

  it('keeps a bot whose chief is the person, a finished turn, and a chief that is no assistant of the account on their own tag', async () => {
    const r = relay({ groups: team() });
    r.report([['s2', 'running', 1], ['s3', 'running', 1]]);
    r.report([['s2', 'idle', 2], ['s3', 'waiting', 2]]);
    await r.reminders.settled();
    const [finished, solo] = r.payloads();
    expect(finished).toMatchObject({ kind: 'finished', name: 'Reviewer' });
    expect(solo).toMatchObject({ name: 'Solo' });
    expect(finished!.tag).not.toBe(solo!.tag);
    const orphan = relay({ groups: [group('g1', [['v2', 's2']], { rank: 'm', members: { v2: { name: 'Reviewer', botId: 'bot_rev', chief: 'bot_gone' } } })] });
    orphan.report([['s2', 'running', 1]]); orphan.report([['s2', 'waiting', 2]]);
    await orphan.reminders.settled();
    expect(orphan.payloads()).toEqual([expect.objectContaining({ name: 'Reviewer', url: '/?mode=bot&section=g1&bot=v2', tag: finished!.tag })]);
  });
});

describe('a reminder outside a change of state', () => {
  it('reminds once per identity that a session needs the person, unless a page shows it or no device can take it', async () => {
    const r = relay({ devices: [subscription('phone'), subscription('tablet', { paused: true })] });
    const release = r.presence.add('alice', session('s1'), () => true);
    expect(r.reminders.remind('alice', session('s1'), 'chain:c_1:tokens')).toBeUndefined();
    release();
    expect(r.reminders.remind('alice', session('s1'), 'chain:c_1:tokens')).toEqual({ subject: 'alice', session: session('s1'), kind: 'needs_you', devices: ['phone'] });
    expect(r.reminders.remind('alice', session('s1'), 'chain:c_1:tokens')).toBeUndefined();
    expect(r.reminders.remind('alice', session('unknown'), 'chain:c_1:depth')).toBeUndefined();
    await r.reminders.settled();
    expect(r.payloads()).toEqual([expect.objectContaining({ kind: 'needs_you', name: 'Chief', url: '/?mode=bot&section=g1&bot=v1' })]);
  });
  it('holds a reminder a page showed and sends it once, when the last page of the account stops showing the session', async () => {
    const r = relay();
    let used = true;
    const first = r.presence.add('alice', session('s1'), () => true);
    const second = r.presence.add('alice', session('s1'), () => used);
    expect(r.reminders.remind('alice', session('s1'), 'chain:c_1:depth')).toBeUndefined();
    first();
    // Another page still shows it.
    expect(r.reminders.recheck('alice')).toEqual([]);
    // That page shows Settings, or is hidden: its report puts the stream out of use.
    used = false;
    expect(r.reminders.recheck('alice')).toEqual([{ subject: 'alice', session: session('s1'), kind: 'needs_you', devices: ['phone'] }]);
    expect(r.reminders.recheck('alice')).toEqual([]);
    expect(r.reminders.remind('alice', session('s1'), 'chain:c_1:depth')).toBeUndefined();
    second();
    await r.reminders.settled();
    expect(r.payloads()).toEqual([expect.objectContaining({ kind: 'needs_you', name: 'Chief' })]);
  });
});


describe('what a reminder says of the message, and the badge it carries', () => {
  const READS: SessionReads = { since: 100, reads: [{ ...session('s1'), readAt: 500 }] };

  it('starts the message on a finished turn: the reply the chat row shows, to every device but one that hides previews', async () => {
    const r = relay({ reads: READS, devices: [subscription('phone'), subscription('desk', { hidePreviews: true })] });
    r.report([['s2', 'running', 1]]);
    r.report([['s2', 'idle', 2, { replyAt: 900, preview: 'Deployed   the site.\nAll checks pass.' }]]);
    await r.reminders.settled();
    const [phone, desk] = r.payloads();
    expect(phone).toMatchObject({ kind: 'finished', text: 'Deployed the site. All checks pass.', badge: 1 });
    expect(desk).toMatchObject({ kind: 'finished', badge: 1 });
    expect(desk).not.toHaveProperty('text');
  });

  it('carries the question a need asks while it is unread, and nothing once the person read it', async () => {
    const r = relay({ reads: READS });
    r.report([['s1', 'running', 1], ['s2', 'running', 1]]);
    r.report([['s1', 'waiting', 2, { replyAt: 400, preview: 'Old reply' }], ['s2', 'waiting', 2, { replyAt: 600, preview: 'Deploy to production?' }]]);
    await r.reminders.settled();
    const byName = Object.fromEntries(r.payloads().map(payload => [payload!.url, payload]));
    expect(byName['/?mode=bot&section=g1&bot=v1']).not.toHaveProperty('text');
    expect(byName['/?mode=bot&section=g1&bot=v2']).toMatchObject({ text: 'Deploy to production?', badge: 2 });
  });

  it('gives a staff bot\'s need, grouped under its chief, the staff bot\'s own message', async () => {
    const groups = [group('g1', [['v1', 's1'], ['v2', 's2']], { rank: 'm', members: { v1: { name: 'Chief', botId: 'bot_chief' }, v2: { name: 'Reviewer', botId: 'bot_rev', chief: 'bot_chief' } } })];
    const r = relay({ groups, reads: READS });
    r.report([['s1', 'idle', 1, { replyAt: 450, preview: 'Chief said' }], ['s2', 'running', 1]]);
    r.report([['s1', 'idle', 1, { replyAt: 450, preview: 'Chief said' }], ['s2', 'waiting', 2, { replyAt: 700, preview: 'Merge the review?' }]]);
    await r.reminders.settled();
    expect(r.payloads()[0]).toMatchObject({ name: 'Chief', member: 'Reviewer', text: 'Merge the review?' });
  });

  it('says the start of the message in at most the payload\'s text length, and nothing for no reply', () => {
    expect(reminderText({ replyAt: 2, preview: `  ${'word '.repeat(60)}` }, 1)).toHaveLength(200);
    expect(reminderText({ replyAt: 2, preview: 'Hi' }, undefined)).toBe('Hi');
    expect(reminderText({ replyAt: 2, preview: 'Hi' }, 2)).toBeUndefined();
    expect(reminderText({ replyAt: 2, preview: '   ' }, undefined)).toBeUndefined();
    expect(reminderText({ preview: 'Hi' }, undefined)).toBeUndefined();
    expect(reminderText(undefined, undefined)).toBeUndefined();
  });

  it('counts the badge as the page counts Chats: needs, then unread replies of chats that are not muted, each listed chat once', () => {
    const groups = [
      group('g1', [['v1', 's1'], ['v2', 's2'], ['v3', 's3'], ['v4', 's4'], ['v5', 's5']], { rank: 'm', members: { v3: { muted: true }, v4: { muted: true }, v5: { hidden: true } } }),
      group('again', [['w1', 's2']], { rank: 'n', members: {} }),
      group('window', [['x1', 's6']], { rank: 'o', members: {} }, { bots: false }),
    ];
    const state = (id: string, value: SessionActivityState, replyAt?: number): [string, ReminderState] =>
      [JSON.stringify(['host', 'codex', id]), { ...session(id), state: value, changedAt: 0, ...(replyAt === undefined ? {} : { replyAt, preview: 'x' }) }];
    const states = new Map([state('s1', 'waiting'), state('s2', 'idle', 900), state('s3', 'idle', 900), state('s4', 'waiting'), state('s5', 'waiting'), state('s6', 'waiting')]);
    // s1 needs you, s2 has an unread reply (listed twice, counted once), s3's unread reply is muted, s4's need counts though muted,
    // s5 is hidden from Chats and s6 is in a group Bot mode does not show.
    expect(badgeCount(groups, states, { since: 100, reads: [] })).toBe(3);
    expect(badgeCount(groups, states, { since: 100, reads: [{ ...session('s2'), readAt: 900 }] })).toBe(2);
    // Before the account keeps read positions, no reply is unread, as on the page.
    expect(badgeCount(groups, states, { reads: [] })).toBe(2);
    // A chat the owner marked unread counts, its replies read or none at all; muted, it does not; read again, it no longer counts.
    const read = { since: 100, reads: [{ ...session('s2'), readAt: 900 }, { ...session('s3'), readAt: 900, markedUnread: true as const }] };
    expect(badgeCount(groups, states, read)).toBe(2);
    expect(badgeCount(groups, new Map([...states, state('s2', 'idle')]), { since: 100, reads: [{ ...session('s2'), readAt: 100, markedUnread: true }] })).toBe(3);
    expect(badgeCount(groups, states, { since: 100, reads: [{ ...session('s2'), readAt: 900, markedUnread: true }] })).toBe(3);
    expect(badgeCount(groups, states, { since: 100, reads: [{ ...session('s2'), readAt: 900 }] })).toBe(2);
  });
});
