import { describe, expect, it } from 'vitest';
import { rankWarmSet, WARM_BOT_WINDOW_MS, WARM_PLAIN_WINDOW_MS, WARM_ROUTINE_LEAD_MS, type WarmCandidate } from './warm-set.js';

const NOW = 100 * 3_600_000;
const H = 3_600_000;
const c = (name: string, over: Partial<WarmCandidate> = {}): WarmCandidate => ({ sessionKey: `claude:${name}`, agentId: `agent-${name}`, ...over });
const keys = (candidates: WarmCandidate[], options: Partial<Parameters<typeof rankWarmSet>[1]> = {}) => rankWarmSet(candidates, { now: NOW, ...options }).map(row => row.sessionKey.replace('claude:', ''));
const tiers = (candidates: WarmCandidate[]) => Object.fromEntries(rankWarmSet(candidates, { now: NOW }).map(row => [row.sessionKey.replace('claude:', ''), row.tier]));

describe('rankWarmSet order of the five kinds', () => {
  it('ranks a running turn or a pending question, then a standing bot, then a due routine, then a recent session, then a sub-session of an active bot', () => {
    const list = [
      c('sub', { subOf: 'claude:bot' }), c('recent', { activeAt: NOW - H }), c('routine', { routineDueAt: NOW + 5 * 60_000 }),
      c('bot', { bot: {} }), c('busy', { busy: true, activeAt: NOW - 1_000 }),
    ];
    expect(keys(list)).toEqual(['busy', 'bot', 'routine', 'recent', 'sub']);
    expect(tiers(list)).toEqual({ busy: 'busy', bot: 'bot', routine: 'routine', recent: 'recent', sub: 'sub' });
  });
  it('is the same whatever the order the candidates come in', () => {
    const list = [c('a', { bot: {} }), c('b', { busy: true }), c('d', { activeAt: NOW }), c('e', { activeAt: NOW - 1 })];
    expect(keys(list)).toEqual(keys([...list].reverse()));
  });
});

describe('rankWarmSet recency windows', () => {
  it('keeps a plain session active for 2 hours and a bot session for 24, both configurable', () => {
    expect(WARM_PLAIN_WINDOW_MS).toBe(2 * H);
    expect(WARM_BOT_WINDOW_MS).toBe(24 * H);
    const list = [c('plain1h', { activeAt: NOW - H }), c('plain3h', { activeAt: NOW - 3 * H }), c('bot3h', { activeAt: NOW - 3 * H, botSession: true }), c('bot25h', { activeAt: NOW - 25 * H, botSession: true })];
    expect(keys(list)).toEqual(['plain1h', 'bot3h']);
    expect(keys(list, { plainWindowMs: 4 * H, botWindowMs: 30 * H })).toEqual(['plain1h', 'bot3h', 'plain3h', 'bot25h']);
  });
  it('treats a session a page shows now as active however old its last activity is, and ranks the more recent first', () => {
    expect(keys([c('old', { activeAt: NOW - 30 * H, shown: true }), c('fresh', { activeAt: NOW - 60_000 })])).toEqual(['old', 'fresh']);
  });
  it('ranks the more recently active first within a kind, then by session key', () => {
    expect(keys([c('b', { activeAt: NOW - 20 * 60_000 }), c('a', { activeAt: NOW - 10 * 60_000 }), c('c', { activeAt: NOW - 10 * 60_000 })])).toEqual(['a', 'c', 'b']);
  });
  it('leaves out a session with no activity and no other reason', () => {
    expect(keys([c('quiet'), c('never', { activeAt: undefined })])).toEqual([]);
  });
});

describe('rankWarmSet routines', () => {
  it('counts a routine due within 15 minutes, or overdue, and not one due later', () => {
    expect(WARM_ROUTINE_LEAD_MS).toBe(15 * 60_000);
    expect(keys([c('soon', { routineDueAt: NOW + 15 * 60_000 }), c('later', { routineDueAt: NOW + 15 * 60_000 + 1 }), c('overdue', { routineDueAt: NOW - 60_000 })])).toEqual(['overdue', 'soon']);
  });
  it('puts the bot whose routine is due first among the standing bots, then the primary bot', () => {
    expect(keys([c('quiet', { bot: {} }), c('primary', { bot: { primary: true } }), c('due', { bot: {}, routineDueAt: NOW + 60_000 })])).toEqual(['due', 'primary', 'quiet']);
  });
});

describe('rankWarmSet sub-sessions', () => {
  it('keeps a sub-session only while its bot is active, and puts them after the bot kinds in the order of their bots', () => {
    const list = [c('bot1', { bot: { primary: true } }), c('bot2', { bot: {} }), c('s2', { subOf: 'claude:bot2', activeAt: NOW - 1000 }), c('s1', { subOf: 'claude:bot1', activeAt: NOW - 5000 }), c('orphan', { subOf: 'claude:gone', activeAt: NOW - 10 })];
    expect(keys(list)).toEqual(['bot1', 'bot2', 's1', 's2']);
  });
  it('ranks a running sub-session with the running turns even when its bot is quiet', () => {
    expect(keys([c('s', { subOf: 'claude:bot', busy: true }), c('x', { bot: {} })])).toEqual(['s', 'x']);
  });
});

describe('rankWarmSet bound', () => {
  it('names at most the most members a set holds, best first', () => {
    const many = Array.from({ length: 80 }, (_, at) => c(`s${String(at).padStart(2, '0')}`, { activeAt: NOW - at * 1000 }));
    const ranked = keys(many);
    expect(ranked).toHaveLength(64);
    expect(ranked[0]).toBe('s00');
  });
});
