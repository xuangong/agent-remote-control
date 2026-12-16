import { describe, expect, it } from 'vitest';
import { createWindowView, type TeamInbox } from '@orchardworks/agent-remote-protocol';
import type { SavedTeam } from './team-delivery.js';
import type { Host } from './broker-types.js';
import { createHostWarm } from './host-warm.js';

const NOW = 10_000_000;
const binding = (name: string) => ({ hostId: 'h', providerId: 'claude', nativeSessionId: name, agentId: `agent-${name}`, generation: 1 });
function harness(heads: Record<string, number | undefined>, options: { presenceActions?: boolean; clock?: { now: number }; shown?: string[]; inbox?: TeamInbox } = {}) {
  const clock = options.clock ?? { now: NOW };
  const timers: Array<() => void> = [];
  const refreshed: string[] = [];
  const reads: string[] = [];
  const host = { id: 'h', journalWarm: true, ...(options.presenceActions ? { presenceActions: true } : {}), ready: true, sessionStates: { states: new Map() } } as unknown as Host;
  const pilot = { ...binding('a'), title: 'Pilot' };
  const warm = createHostWarm({
    state: { bindings: new Map([['a', binding('a')], ['b', binding('b')]]), teams: options.inbox ? [{ status: 'active', members: [], inbox: options.inbox } as SavedTeam] : [] },
    groups: () => options.inbox ? [{ window: { schemaVersion: 3, id: 'g', title: 'Team', revision: 0, views: [createWindowView('v', pilot, 'primary')], selectedViewId: 'v', selectedPrimaryViewId: 'v' },
      bots: { rank: 'm', members: { v: { name: 'Pilot', botId: options.inbox.botId } } } }] : [],
    now: () => clock.now,
    scheduler: { setTimeout: (callback: () => void) => { timers.push(callback); return timers.length; }, clearTimeout: () => {} },
    shown: () => options.shown ?? [], refresh: target => { refreshed.push(target.id); },
    headActivity: async (_hostId, key) => { reads.push(key); return heads[key]; },
  });
  return { warm, host, refreshed, reads };
}
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

describe('the owner\'s resident cap (H7)', () => {
  it('rides on the message to a Controller that asked for it, also with warming off, and never on one that did not', () => {
    const asked = harness({});
    Object.assign(asked.host, { residentBudget: true, residentCap: 3 });
    expect(asked.warm.message(asked.host, []).residentCap).toBe(3);
    Object.assign(asked.host, { warmLimit: 0 });
    expect(asked.warm.message(asked.host, [])).toEqual({ members: [], limit: 0, residentCap: 3 });
    const plain = harness({});
    Object.assign(plain.host, { residentCap: 3 });
    expect(plain.warm.message(plain.host, [])).not.toHaveProperty('residentCap');
    const unset = harness({});
    Object.assign(unset.host, { residentBudget: true });
    expect(unset.warm.message(unset.host, [])).not.toHaveProperty('residentCap');
  });
});

describe('the journal heads a Host warm set learns activity from', () => {
  it('ranks a session by the time of its journal head once read, and asks the Host to send the set again', async () => {
    const { warm, host, refreshed, reads } = harness({ 'claude:a': NOW - 60_000, 'claude:b': NOW - 3 * 3_600_000 });
    expect(warm.message(host, []).members).toEqual([]);
    await flush();
    expect(reads.sort()).toEqual(['claude:a', 'claude:b']);
    expect(refreshed).toEqual(['h']);
    expect(warm.message(host, []).members).toEqual([{ sessionKey: 'claude:a', agentId: 'agent-a' }]);
  });
  it('reads each head once until it is stale, and does not ask for a refresh when nothing was learned', async () => {
    const { warm, host, refreshed, reads } = harness({});
    warm.message(host, []); await flush();
    warm.message(host, []); await flush();
    expect(reads).toHaveLength(2);
    expect(refreshed).toEqual([]);
  });
});

describe('the owner commands for a bot session (H6)', () => {
  const recent = { 'claude:a': NOW - 60_000, 'claude:b': NOW - 120_000 };
  const settle = async (warm: ReturnType<typeof harness>['warm'], host: Host) => { warm.message(host, []); await flush(); };

  it('puts a prepared session first at once, even one nothing ranks, and for a limited time', async () => {
    const clock = { now: NOW }, { warm, host, refreshed } = harness({}, { clock });
    expect(warm.message(host, []).members).toEqual([]);
    warm.command(host, { action: 'prepare', sessionKey: 'claude:b', agentId: 'agent-b' });
    expect(refreshed).toEqual(['h']);
    expect(warm.message(host, []).members).toEqual([{ sessionKey: 'claude:b', agentId: 'agent-b' }]);
    clock.now += 31 * 60_000;
    expect(warm.message(host, []).members).toEqual([]);
  });
  it('takes a released session out of the set until a page shows it, and a prepare takes it back', async () => {
    const { warm, host } = harness(recent);
    await settle(warm, host);
    expect(warm.message(host, []).members.map(member => member.sessionKey)).toEqual(['claude:a', 'claude:b']);
    warm.command(host, { action: 'release', sessionKey: 'claude:a', agentId: 'agent-a' });
    expect(warm.message(host, []).members.map(member => member.sessionKey)).toEqual(['claude:b']);
    warm.command(host, { action: 'prepare', sessionKey: 'claude:a', agentId: 'agent-a' });
    expect(warm.message(host, []).members.map(member => member.sessionKey)).toEqual(['claude:a', 'claude:b']);
    warm.command(host, { action: 'release', sessionKey: 'claude:a', agentId: 'agent-a' });
    warm.noteShown('h', ['claude:a']);
    expect(warm.message(host, ['claude:a']).members.map(member => member.sessionKey)).toContain('claude:a');
  });
  it('keeps a session released while a page shows it out of the set while that page stays, and takes it back when a page shows it again or a turn starts', async () => {
    const { warm, host } = harness(recent);
    await settle(warm, host);
    const keys = (shown: string[]) => warm.message(host, shown).members.map(member => member.sessionKey);
    warm.noteShown('h', ['claude:a']);
    warm.command(host, { action: 'release', sessionKey: 'claude:a', agentId: 'agent-a' });
    // The page that showed the bot when the owner let it sleep is still open: the bot stays out.
    warm.noteShown('h', ['claude:a']);
    expect(keys(['claude:a'])).not.toContain('claude:a');
    // The person leaves it and opens it again: it is used again.
    warm.noteShown('h', []);
    expect(keys([])).not.toContain('claude:a');
    warm.noteShown('h', ['claude:a']);
    expect(keys(['claude:a'])).toContain('claude:a');
    // Released again while shown, then a send starts a turn: it is used again.
    warm.command(host, { action: 'release', sessionKey: 'claude:a', agentId: 'agent-a' });
    expect(keys(['claude:a'])).not.toContain('claude:a');
    (host.sessionStates!.states as Map<string, unknown>).set(JSON.stringify(['claude', 'a']), { providerId: 'claude', nativeSessionId: 'a', state: 'running', changedAt: NOW });
    expect(keys(['claude:a'])).toContain('claude:a');
  });
  it.each(['running', 'waiting', 'background'])('honours release across a stale inbox approval and a due routine until the Host reports %s', activity => {
    const inbox: TeamInbox = { botId: 'b_' + '1'.repeat(32), waiting: true, routines: [
      { id: 'review', name: 'review', by: 'system', review: true, schedule: { kind: 'quiet', minutes: 10 }, anchor: NOW - 600_000, dueAt: NOW, runs: [], runCount: 0 },
    ] };
    const { warm, host } = harness({}, { presenceActions: true, inbox });
    const states = host.sessionStates!.states as Map<string, unknown>;
    const report = (state: string) => states.set('a', { providerId: 'claude', nativeSessionId: 'a', state, changedAt: NOW });
    const shown = ['claude:a'];
    warm.noteShown('h', shown);
    const keys = () => warm.message(host, shown).members.map(member => member.sessionKey);
    report('waiting');
    expect(keys()).toContain('claude:a');
    // The Host saw the answer first. The inbox is still one poll behind.
    report('idle');
    warm.command(host, { action: 'release', sessionKey: 'claude:a', agentId: 'agent-a' });
    expect(keys()).not.toContain('claude:a');
    states.clear();
    expect(keys()).not.toContain('claude:a');
    delete inbox.waiting;
    expect(keys()).not.toContain('claude:a');
    report(activity);
    expect(keys()).toContain('claude:a');
  });

  it('sends a command once, with its own id, to a Controller that takes commands, and never to one that does not', async () => {
    const taking = harness(recent, { presenceActions: true });
    taking.warm.command(taking.host, { action: 'retry', sessionKey: 'claude:a', agentId: 'agent-a' });
    const message = taking.warm.message(taking.host, []);
    expect(message.commands).toEqual([{ id: expect.stringMatching(/^cmd-/), action: 'retry', sessionKey: 'claude:a', agentId: 'agent-a' }]);
    expect(taking.warm.unchanged(taking.host, { sessionKeys: [], warm: message })).toBe(false);
    taking.warm.sent(taking.host, { sessionKeys: [], warm: message });
    expect(taking.warm.message(taking.host, []).commands).toBeUndefined();
    const plain = harness(recent);
    plain.warm.command(plain.host, { action: 'retry', sessionKey: 'claude:a', agentId: 'agent-a' });
    expect(plain.warm.message(plain.host, [])).not.toHaveProperty('commands');
  });
  it('keeps a command whose message was not sent, and gives two commands two ids', async () => {
    const f = harness(recent, { presenceActions: true });
    f.warm.command(f.host, { action: 'release', sessionKey: 'claude:a', agentId: 'agent-a' });
    f.warm.command(f.host, { action: 'prepare', sessionKey: 'claude:b', agentId: 'agent-b' });
    const first = f.warm.message(f.host, []).commands!;
    expect(new Set(first.map(item => item.id)).size).toBe(2);
    expect(f.warm.message(f.host, []).commands).toEqual(first);
  });
});
