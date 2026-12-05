import { describe, expect, it } from 'vitest';
import type { Host } from './broker-types.js';
import { createHostWarm } from './host-warm.js';

const NOW = 10_000_000;
const binding = (name: string) => ({ hostId: 'h', providerId: 'claude', nativeSessionId: name, agentId: `agent-${name}`, generation: 1 });
function harness(heads: Record<string, number | undefined>) {
  const timers: Array<() => void> = [];
  const refreshed: string[] = [];
  const reads: string[] = [];
  const host = { id: 'h', journalWarm: true, ready: true, sessionStates: { states: new Map() } } as unknown as Host;
  const warm = createHostWarm({
    state: { bindings: new Map([['a', binding('a')], ['b', binding('b')]]), teams: [] }, now: () => NOW,
    scheduler: { setTimeout: (callback: () => void) => { timers.push(callback); return timers.length; }, clearTimeout: () => {} },
    shown: () => [], refresh: target => { refreshed.push(target.id); },
    headActivity: async (_hostId, key) => { reads.push(key); return heads[key]; },
  });
  return { warm, host, refreshed, reads };
}
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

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
