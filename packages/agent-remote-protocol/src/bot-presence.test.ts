import { describe, expect, it } from 'vitest';
import { derivePresence, PresenceRecord, PRESENCE_HISTORY_LIMIT } from './bot-presence.js';
import { BOT_PRESENCE_VECTORS } from './testing/bot-presence.vectors.js';
import { Value } from '@sinclair/typebox/value';

describe('derivePresence', () => {
  it.each(BOT_PRESENCE_VECTORS.map(vector => [vector.name, vector] as const))('%s', (_name, { facts, presence }) => {
    expect(derivePresence(facts)).toEqual(presence);
  });
  it('only offline carries a reason, and only an open failure carries a failure code', () => {
    for (const { facts } of BOT_PRESENCE_VECTORS) {
      const result = derivePresence(facts);
      if (result && result.state !== 'offline') expect(result.reason).toBeUndefined();
      if (result && result.reason !== 'open_failed') expect(result.failure).toBeUndefined();
    }
  });
});

describe('PresenceRecord', () => {
  it('accepts a record with its history and refuses unknown fields and a longer history than it keeps', () => {
    const record = { botId: 'b_1', current: { state: 'offline', since: 5, reason: 'open_failed', failure: 'native_unresponsive', abnormal: 'offline', incidentId: 'inc-abcdef12' }, actions: ['retry'],
      history: [{ at: 5, from: 'online', to: 'offline', reason: 'open_failed', failure: 'native_unresponsive', previousMs: 40, abnormal: 'offline', incidentId: 'inc-abcdef12', repeats: 2 }] };
    expect(Value.Check(PresenceRecord, record)).toBe(true);
    expect(Value.Check(PresenceRecord, { ...record, content: 'hello' })).toBe(false);
    expect(Value.Check(PresenceRecord, { ...record, history: Array.from({ length: PRESENCE_HISTORY_LIMIT + 1 }, () => record.history[0]) })).toBe(false);
  });
});
