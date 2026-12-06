import { describe, expect, it } from 'vitest';
import { PRESENCE_HISTORY_LIMIT, PRESENCE_HISTORY_MS } from '@orchardworks/agent-remote-protocol';
import { createPresenceLedger, type PresenceIncidentRequest, type PresenceObservation } from './presence-ledger.js';

const MIN = 60_000;
function ledger(answer?: (request: PresenceIncidentRequest) => string | undefined) {
  let time = 1_000_000;
  const requests: PresenceIncidentRequest[] = [];
  const ports = { now: () => time, incident: async (request: PresenceIncidentRequest) => { requests.push(request); return answer ? answer(request) : `inc-${requests.length}0000000`; } };
  return { ledger: createPresenceLedger(ports), requests, advance: (ms: number) => { time += ms; } };
}
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
const online: PresenceObservation = { state: 'online', reachable: true, hostId: 'mac' };
const dormant: PresenceObservation = { state: 'dormant', reachable: true, hostId: 'mac' };
const hostOffline: PresenceObservation = { state: 'offline', reason: 'host_offline', abnormal: 'offline', reachable: false, hostId: 'mac', providerId: 'claude' };
const grace: PresenceObservation = { state: 'offline', reason: 'reconnecting', reachable: false, hostId: 'mac' };
const openFailed = (failure: string): PresenceObservation => ({ state: 'offline', reason: 'open_failed', failure, abnormal: 'offline', reachable: true, hostId: 'mac', providerId: 'claude' });

describe('transitions (L1, L2)', () => {
  it('records nothing for an unchanged reading, and a transition with from, to and how long the bot stayed', () => {
    const f = ledger();
    expect(f.ledger.observe('b1', dormant)).toMatchObject({ to: 'dormant', hostId: 'mac' });
    expect(f.ledger.observe('b1', dormant)).toBeUndefined();
    f.advance(5 * MIN);
    expect(f.ledger.observe('b1', online)).toMatchObject({ from: 'dormant', to: 'online', previousMs: 5 * MIN });
    expect(f.ledger.history('b1').map(item => item.to)).toEqual(['online', 'dormant']);
    expect(f.ledger.current('b1')).toMatchObject({ state: 'online', since: 1_000_000 + 5 * MIN });
  });
  it('treats a changed reason or failure code as a transition, and an unknown presence as no reading', () => {
    const f = ledger();
    f.ledger.observe('b1', openFailed('a')); f.advance(MIN);
    expect(f.ledger.observe('b1', openFailed('b'))).toMatchObject({ failure: 'b', previousMs: MIN });
    expect(f.ledger.observe('b1', undefined)).toBeUndefined();
    expect(f.ledger.current('b1')).toMatchObject({ failure: 'b' });
  });
  it(`keeps the last ${PRESENCE_HISTORY_LIMIT} transitions of a bot, apart from other bots`, () => {
    const f = ledger();
    for (let i = 0; i < 80; i++) { f.ledger.observe('b1', i % 2 ? online : dormant); f.advance(1_000); }
    f.ledger.observe('b2', online);
    expect(f.ledger.history('b1')).toHaveLength(PRESENCE_HISTORY_LIMIT);
    expect(f.ledger.history('b1')[0]!.at).toBeGreaterThan(f.ledger.history('b1')[1]!.at);
    expect(f.ledger.history('b2')).toHaveLength(1);
  });
  it('drops transitions older than seven days but never the current record', () => {
    const f = ledger();
    f.ledger.observe('b1', dormant); f.advance(2 * 24 * 3_600_000);
    f.ledger.observe('b1', online); f.advance(PRESENCE_HISTORY_MS - 24 * 3_600_000 + 1);
    expect(f.ledger.history('b1').map(item => item.to)).toEqual(['online']);
    f.advance(PRESENCE_HISTORY_MS);
    expect(f.ledger.history('b1')).toEqual([]);
    expect(f.ledger.current('b1')).toMatchObject({ state: 'online' });
  });
  it('forgets a bot that left the roster', () => {
    const f = ledger();
    f.ledger.observe('b1', online); f.ledger.observe('b2', online);
    f.ledger.retain(new Set(['b2']));
    expect(f.ledger.current('b1')).toBeUndefined();
    expect(f.ledger.current('b2')).toBeDefined();
  });
});

describe('abnormal episodes and their incidents (L3, L4)', () => {
  it('opens one incident when an open failure begins, writes it with the codes, and tells the transition and the current record its id', async () => {
    const f = ledger();
    f.ledger.observe('b1', online); f.advance(MIN);
    f.ledger.observe('b1', openFailed('native_unresponsive'));
    await settle();
    expect(f.requests).toEqual([{ botKey: 'b1', hostId: 'mac', cause: 'offline', reason: 'open_failed', failure: 'native_unresponsive', providerId: 'claude' }]);
    expect(f.ledger.history('b1')[0]).toMatchObject({ abnormal: 'offline', incidentId: 'inc-10000000', repeats: 1 });
    expect(f.ledger.current('b1')).toMatchObject({ abnormal: 'offline', incidentId: 'inc-10000000' });
  });
  it('collapses repeats of one cause into the one incident while it is open, even when the failure code changes or the Host grace comes between', async () => {
    const f = ledger();
    f.ledger.observe('b1', openFailed('a')); await settle();
    f.ledger.observe('b1', openFailed('b')); f.ledger.observe('b1', grace); f.ledger.observe('b1', openFailed('a'));
    await settle();
    expect(f.requests).toHaveLength(1);
    const history = f.ledger.history('b1');
    expect(history.map(item => item.repeats)).toEqual([3, undefined, 2, 1]);
    expect(new Set(history.flatMap(item => item.incidentId ? [item.incidentId] : [])).size).toBe(1);
  });
  it('opens a new incident when the cause came back after a normal reading, and one for each different cause', async () => {
    const f = ledger();
    f.ledger.observe('b1', openFailed('a')); await settle();
    f.ledger.observe('b1', online);
    f.ledger.observe('b1', openFailed('a')); await settle();
    expect(f.requests).toHaveLength(2);
    f.ledger.observe('b1', { state: 'offline', reason: 'provider_unavailable', abnormal: 'offline', reachable: true, hostId: 'mac' }); await settle();
    expect(f.requests).toHaveLength(3);
  });
  it('records a working turn with no progress and a stale request, each its own cause, and clears them with a normal reading', async () => {
    const f = ledger();
    f.ledger.observe('b1', { state: 'working', abnormal: 'stuck_working', reachable: true, hostId: 'mac' }); await settle();
    f.ledger.observe('b1', { state: 'needs_you', abnormal: 'stale_needs_you', reachable: true, hostId: 'mac' }); await settle();
    expect(f.requests.map(request => request.cause)).toEqual(['stuck_working', 'stale_needs_you']);
    f.ledger.observe('b1', { state: 'working', reachable: true });
    expect(f.ledger.current('b1')).not.toHaveProperty('abnormal');
  });
  it('does not call the Host grace abnormal, and does not open an incident for it', async () => {
    const f = ledger();
    f.ledger.observe('b1', online); f.ledger.observe('b1', grace); await settle();
    expect(f.requests).toEqual([]);
    expect(f.ledger.history('b1')[0]).not.toHaveProperty('abnormal');
  });
  it('reports a Host that was away when it is reachable again, with how long it lasted, and gives the transition the incident id', async () => {
    const f = ledger();
    f.ledger.observe('b1', online); f.advance(MIN);
    f.ledger.observe('b1', hostOffline); await settle();
    expect(f.requests).toEqual([]);
    f.advance(10 * MIN);
    f.ledger.observe('b1', hostOffline); f.advance(MIN);
    f.ledger.observe('b1', dormant); await settle();
    expect(f.requests).toEqual([{ botKey: 'b1', hostId: 'mac', cause: 'offline', reason: 'host_offline', providerId: 'claude', durationMs: 11 * MIN }]);
    expect(f.ledger.history('b1').find(item => item.reason === 'host_offline')).toMatchObject({ incidentId: 'inc-10000000' });
  });
  it('leaves the incident id out when the port could not write it, and does not ask again for that episode', async () => {
    const f = ledger(() => undefined);
    f.ledger.observe('b1', openFailed('a')); await settle();
    f.ledger.observe('b1', openFailed('b')); await settle();
    expect(f.requests).toHaveLength(1);
    expect(f.ledger.history('b1')[0]).not.toHaveProperty('incidentId');
  });
  it('carries no field outside the record a page may read: only codes, ids, words and numbers', async () => {
    const f = ledger();
    f.ledger.observe('b1', { ...openFailed('a'), reasonWords: 'Could not open' }); await settle();
    expect(Object.keys(f.ledger.history('b1')[0]!).sort()).toEqual(['abnormal', 'at', 'failure', 'hostId', 'incidentId', 'providerId', 'reason', 'reasonWords', 'repeats', 'to']);
  });
});
