import { describe, expect, it } from 'vitest';
import { BOT_PRESENCE_VECTORS } from '@orchardworks/agent-remote-protocol/testing';
import type { PresenceFacts } from '@orchardworks/agent-remote-protocol';
import { botPresence, presenceFactsOf, presenceTitle, presenceWords, type BotPresence, type BotPresenceFacts, type PresenceState } from './bot-presence.js';
import { messageCatalogue, translator } from './messages.js';

/** The shared table, read through the page's own facts: the same rows the Relay's recorder reads. */
const clientFacts = (facts: PresenceFacts): BotPresenceFacts => ({ activity: facts.activity, asleep: false,
  ...(facts.host ? { host: { online: facts.host === 'online', ...(facts.host === 'reconnecting' ? { reconnecting: true as const } : {}), ...(facts.host === 'uninstalled' ? { uninstalled: true as const } : {}), name: 'Mac mini' } } : {}),
  ...(facts.providerAvailable === undefined ? {} : { provider: { name: 'Claude', available: facts.providerAvailable } }), ...(facts.residency ? { residency: facts.residency } : {}), ...(facts.needsYou ? { needsYou: true } : {}),
  ...(facts.delegated ? { delegated: facts.delegated } : {}) });

describe('botPresence', () => {
  it.each(BOT_PRESENCE_VECTORS.map(vector => [vector.name, vector] as const))('%s', (_name, { facts, presence }) => {
    const result = botPresence(clientFacts(facts));
    if (presence === undefined) expect(result).toBeUndefined();
    else expect(result).toMatchObject({ asleep: false, ...presence });
  });

  it('reads exactly what the shared rule reads: the Relay and the page cannot disagree on the same facts', () => {
    for (const { facts } of BOT_PRESENCE_VECTORS) expect(presenceFactsOf(clientFacts(facts))).toEqual(facts);
  });

  describe('the Resting mark', () => {
    const idle = { activity: 'idle', host: { online: true }, asleep: true } as const;
    it('keeps presence and sits beside it', () => {
      expect(botPresence({ ...idle, residency: { resident: false } })).toEqual({ state: 'dormant', asleep: true });
      expect(botPresence({ ...idle, residency: { resident: true } })).toEqual({ state: 'online', asleep: true });
      expect(botPresence({ ...idle, activity: 'waiting' })).toEqual({ state: 'needs_you', asleep: true });
      expect(botPresence({ ...idle, activity: 'offline', host: { online: false } })).toEqual({ state: 'offline', reason: 'host_offline', asleep: true });
    });
  });
});

const presence = (state: PresenceState, extra: Partial<BotPresence> = {}): BotPresence => ({ state, asleep: false, ...extra });
const names = { host: 'Mac mini', provider: 'Claude' };

describe('presenceWords', () => {
  const en = translator('en'), zh = translator('zh');
  it.each([
    ['needs_you', 'Needs you', '举手'], ['working', 'Working', '忙碌'], ['online', 'Online', '在线'], ['dormant', 'Dormant', '休眠'], ['offline', 'Offline', '离线'],
  ] as const)('says %s in one word of each language', (state, english, chinese) => {
    expect(presenceWords(presence(state), en, names)).toEqual({ label: english });
    expect(presenceWords(presence(state), zh, names)).toEqual({ label: chinese });
  });

  it('says how long a working bot\'s main session has been busy past its limit, and nothing more within it (operating model 2.5)', () => {
    const busy = botPresence({ activity: 'running', asleep: false, busyMinutes: 12 })!;
    expect(presenceWords(busy, en, names)).toEqual({ label: 'Working', detail: 'Main session busy 12 min' });
    expect(presenceWords(busy, zh, names)).toEqual({ label: '忙碌', detail: '主会话忙 12 分钟' });
    expect(presenceWords(botPresence({ activity: 'running', asleep: false })!, zh, names)).toEqual({ label: '忙碌' });
  });

  it('says reconnecting with its own word during the grace, offline after it', () => {
    expect(presenceWords(presence('offline', { reason: 'reconnecting' }), zh, names)).toEqual({ label: '重新连接中', detail: 'Mac mini正在重新连接' });
    expect(presenceWords(presence('offline', { reason: 'host_offline' }), zh, names)).toEqual({ label: '离线', detail: 'Mac mini离线' });
  });

  it('gives each offline cause its reason', () => {
    expect(presenceWords(presence('offline', { reason: 'host_offline' }), en, names).detail).toBe('Mac mini is offline');
    expect(presenceWords(presence('offline', { reason: 'host_uninstalled' }), en, names).detail).toBe("Mac mini's Controller was uninstalled");
    expect(presenceWords(presence('offline', { reason: 'provider_unavailable' }), zh, names).detail).toBe('Mac mini 上找不到 Claude，或已关闭');
    expect(presenceWords(presence('offline', { reason: 'open_failed', failure: 'native_unresponsive' }), zh, names).detail).toBe('打开失败：本机命令行没有响应');
    expect(presenceWords(presence('offline', { reason: 'open_failed', failure: 'process_spawn_failed' }), en, names).detail).toBe('Could not open: Claude could not be started on Mac mini');
  });

  it('words an unknown failure code generally and an unnamed computer by its place', () => {
    expect(presenceWords(presence('offline', { reason: 'open_failed', failure: 'something_new' }), en, names).detail).toBe('Could not open: the session did not open');
    expect(presenceWords(presence('offline', { reason: 'host_offline' }), en).detail).toBe('this computer is offline');
  });

  it('says an online bot runs work in the background after its turn, beside what else works for it, and its dot breathes (P21)', () => {
    expect(presenceWords(presence('online', { background: true }), zh, names)).toEqual({ label: '在线', detail: '后台运行中' });
    expect(presenceWords(presence('online', { background: true, delegated: { subSessions: 1, subagents: 0 } }), en, names))
      .toEqual({ label: 'Online', detail: 'Running in the background · 1 sub-session working' });
    expect(botPresence({ activity: 'background', host: { online: true }, asleep: false })).toEqual({ state: 'online', background: true, asleep: false });
  });

  it('says what works for an online bot beside its word, in each language', () => {
    const delegated = (subSessions: number, subagents: number) => presence('online', { delegated: { subSessions, subagents } });
    expect(presenceWords(delegated(2, 0), zh, names)).toEqual({ label: '在线', detail: '2 个子会话在工作' });
    expect(presenceWords(delegated(0, 1), zh, names)).toEqual({ label: '在线', detail: '1 个子代理在工作' });
    expect(presenceWords(delegated(2, 1), zh, names)).toEqual({ label: '在线', detail: '2 个子会话、1 个子代理在工作' });
    expect(presenceWords(delegated(1, 0), en, names)).toEqual({ label: 'Online', detail: '1 sub-session working' });
    expect(presenceWords(delegated(0, 3), en, names)).toEqual({ label: 'Online', detail: '3 subagents working' });
    expect(presenceWords(delegated(2, 1), en, names)).toEqual({ label: 'Online', detail: '2 sub-sessions and 1 subagent working' });
  });

  it('has Chinese words for every English presence message', () => {
    const keys = Object.keys(messageCatalogue('en')).filter(key => key.startsWith('presence.'));
    expect(keys.length).toBeGreaterThan(20);
    for (const key of keys) expect(messageCatalogue('zh')).toHaveProperty(key);
  });
});

describe('presenceTitle', () => {
  it('joins the label, the reason and the Resting mark, so colour is never the only signal', () => {
    const en = translator('en');
    expect(presenceTitle(presence('online'), en)).toBe('Online');
    expect(presenceTitle(presence('dormant', { asleep: true }), en)).toBe('Dormant · Resting');
    expect(presenceTitle(presence('offline', { reason: 'host_offline' }), en, names)).toBe('Offline · Mac mini is offline');
    expect(presenceTitle(presence('online', { delegated: { subSessions: 2, subagents: 0 } }), translator('zh'))).toBe('在线 · 2 个子会话在工作');
  });
});
