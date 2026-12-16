import { describe, expect, it } from 'vitest';
import { collectWarmCandidates, type WarmFacts } from './warm-facts.js';

const NOW = 1_000_000;
const facts = (over: Partial<WarmFacts> = {}): WarmFacts => ({ hostId: 'h', bindings: [], states: [], bots: [], teams: [], shown: new Set(), lastShownAt: new Map(), ...over });
const binding = (name: string, extra: Record<string, unknown> = {}) => ({ hostId: 'h', providerId: 'claude', nativeSessionId: name, agentId: `agent-${name}`, ...extra });
const by = (candidates: ReturnType<typeof collectWarmCandidates>, name: string) => candidates.find(candidate => candidate.sessionKey === `claude:${name}`);

describe('collectWarmCandidates', () => {
  it('takes only bindings of this Host that are the owner\'s own main sessions', () => {
    const list = collectWarmCandidates(facts({ ownerSubject: 'me', bindings: [binding('mine'), binding('mine2', { creatorSubject: 'me' }), binding('shared', { creatorSubject: 'other' }), binding('child', { parentNativeSessionId: 'mine' }), { ...binding('else'), hostId: 'other-host' }] }));
    expect(list.map(candidate => candidate.sessionKey)).toEqual(['claude:mine', 'claude:mine2']);
    expect(list[0]!.agentId).toBe('agent-mine');
  });
  it('marks a running or waiting session busy and takes its last activity from the state', () => {
    const list = collectWarmCandidates(facts({ bindings: [binding('r'), binding('w'), binding('i')], states: [
      { providerId: 'claude', nativeSessionId: 'r', state: 'running', changedAt: 10 }, { providerId: 'claude', nativeSessionId: 'w', state: 'waiting', changedAt: 20, replyAt: 30 },
      { providerId: 'claude', nativeSessionId: 'i', state: 'idle', changedAt: 40, updatedAt: 50 }] }));
    expect([by(list, 'r')!.busy, by(list, 'w')!.busy, by(list, 'i')!.busy]).toEqual([true, true, undefined]);
    expect([by(list, 'r')!.activeAt, by(list, 'w')!.activeAt, by(list, 'i')!.activeAt]).toEqual([10, 30, 50]);
  });
  it('marks a session whose background work runs after its turn busy: releasing its runtime would end that work', () => {
    const list = collectWarmCandidates(facts({ bindings: [binding('b')], states: [{ providerId: 'claude', nativeSessionId: 'b', state: 'background', changedAt: 60 }] }));
    expect(by(list, 'b')).toMatchObject({ busy: true, activeAt: 60 });
  });
  it('marks a standing bot, its primary mark, a pending question on its inbox, and the earliest routine still to run', () => {
    const inbox = (extra: Record<string, unknown>) => ({ status: 'active', inbox: { botId: 'b_1', ...extra }, members: [] }) as never;
    const list = collectWarmCandidates(facts({ bindings: [binding('bot')], bots: [{ key: 'b_1', hostId: 'h', providerId: 'claude', nativeSessionId: 'bot', primary: true }],
      teams: [inbox({ waiting: true, routines: [{ dueAt: 900 }, { dueAt: 500 }, { dueAt: 100, paused: true }, { dueAt: 50, finished: true }, {}] })] }));
    expect(by(list, 'bot')).toMatchObject({ bot: { primary: true }, botSession: true, busy: true, routineDueAt: 500 });
  });
  it('ties a live sub-session to the bot that started it and leaves ended ones out', () => {
    const task = (worker: string, state: string) => ({ task: { state }, members: [{ id: 'w', role: 'leader', hostId: 'h', providerId: 'claude', nativeSessionId: worker }, { id: 'o', role: 'requester', hostId: 'h', providerId: 'claude', nativeSessionId: 'bot' }] }) as never;
    const list = collectWarmCandidates(facts({ bindings: [binding('bot'), binding('live'), binding('done')], bots: [{ key: 'b_1', hostId: 'h', providerId: 'claude', nativeSessionId: 'bot' }],
      teams: [task('live', 'working'), task('done', 'ended')] }));
    expect(by(list, 'live')).toMatchObject({ subOf: 'claude:bot', botSession: true });
    expect(by(list, 'done')!.subOf).toBeUndefined();
  });
  it('counts a session a page shows now, and the last time one was shown, as activity', () => {
    const list = collectWarmCandidates(facts({ bindings: [binding('open'), binding('closed')], shown: new Set(['claude:open']), lastShownAt: new Map([['claude:closed', NOW - 5]]) }));
    expect(by(list, 'open')!.shown).toBe(true);
    expect(by(list, 'closed')).toMatchObject({ activeAt: NOW - 5 });
  });
  it('counts the time of the session\'s journal head as activity when no state says more, so a session nobody reports a state for is still seen', () => {
    const list = collectWarmCandidates(facts({ bindings: [binding('quiet'), binding('stated')], headActivity: new Map([['claude:quiet', NOW - 7], ['claude:stated', NOW - 100]]),
      states: [{ providerId: 'claude', nativeSessionId: 'stated', state: 'idle', changedAt: NOW - 3 }] }));
    expect(by(list, 'quiet')!.activeAt).toBe(NOW - 7);
    expect(by(list, 'stated')!.activeAt).toBe(NOW - 3);
  });
  it('never carries a title, a path, a prompt or anything of a session but its identity and the figures above', () => {
    const list = collectWarmCandidates(facts({ bindings: [binding('s')], states: [{ providerId: 'claude', nativeSessionId: 's', state: 'idle', changedAt: 1, preview: 'secret text' }] }));
    expect(JSON.stringify(list)).not.toContain('secret');
  });
});
