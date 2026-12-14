import { describe, expect, it } from 'vitest';
import { derivePresence, PRESENCE_STALE_WAITING_MS, PRESENCE_STUCK_WORKING_MS, type PresenceFacts } from '@orchardworks/agent-remote-protocol';
import { BOT_PRESENCE_VECTORS } from '@orchardworks/agent-remote-protocol/testing';
import { observationOf, presenceFactsOf, reasonWords, type PresenceWorld } from './presence-facts.js';

const NOW = 5_000_000;
/**
 * The world the Relay would read for the facts of a vector row, or undefined when the Relay cannot hold such a world (it never knows a Host's sessions while the Host is away).
 * The Relay counts a bot's working sub-sessions but knows no native subagents, so it reads no row with subagents; a page's own open (P20) is the page's, so it reads
 * no waking row either. It hears of background work only in a Host's report of its sessions, which says whether the runtime is resident too.
 */
function worldOf(facts: PresenceFacts): PresenceWorld | undefined {
  if (facts.activity === 'background' && !facts.residency) return undefined;
  if (facts.needsYou || facts.delegated?.subagents || facts.residency?.waking || !facts.host || facts.host !== 'online' && facts.activity !== 'offline') return undefined;
  const host = { online: facts.host === 'online', ...(facts.host === 'reconnecting' ? { reconnecting: true } : {}), ...(facts.host === 'uninstalled' ? { uninstalled: true } : {}) };
  const state = facts.activity === 'starting' ? 'running' : facts.activity === 'unknown' ? 'idle' : ['running', 'waiting', 'idle', 'failed', 'background'].includes(facts.activity) ? facts.activity as 'running' : undefined;
  const session = facts.residency && state ? { state, changedAt: NOW - 1_000, resident: facts.residency.resident, ...(facts.residency.openFailure ? { openFailure: facts.residency.openFailure } : {}) } : undefined;
  const reports = facts.residency ? { ...(session ? { session } : facts.residency.openFailure ? { session: { state: 'idle' as const, changedAt: NOW, resident: false, openFailure: facts.residency.openFailure } } : {}) } : undefined;
  return { now: NOW, bot: { hostId: 'mac', providerId: 'claude' }, host, providerAvailable: facts.providerAvailable, reports, ...(facts.delegated?.subSessions ? { delegated: facts.delegated } : {}) };
}

describe('the Relay reads the shared presence table (agreement with the page)', () => {
  const rows = BOT_PRESENCE_VECTORS.flatMap(row => { const world = worldOf(row.facts); return world ? [[row.name, world, row.presence] as const] : []; });
  it('covers most rows of the table', () => { expect(rows.length).toBeGreaterThanOrEqual(20); });
  it.each(rows)('%s', (_name, world, presence) => {
    expect(derivePresence(presenceFactsOf(world))).toEqual(presence);
    const observation = observationOf(world);
    if (!presence) expect(observation).toBeUndefined();
    else expect(observation).toMatchObject({ state: presence.state, ...(presence.reason ? { reason: presence.reason } : {}), ...(presence.failure ? { failure: presence.failure } : {}) });
  });
});

describe('what the Relay marks abnormal and why (F3, F4)', () => {
  const online: PresenceWorld = { now: NOW, bot: { hostId: 'mac', providerId: 'claude' }, host: { online: true }, providerAvailable: true, reports: { session: { state: 'idle', changedAt: NOW, resident: true } } };
  const withSession = (session: NonNullable<NonNullable<PresenceWorld['reports']>['session']>, extra: Partial<PresenceWorld> = {}): PresenceWorld => ({ ...online, reports: { session }, ...extra });

  it('does not mark a quiet bot, a bot inside the Host grace, or a short turn', () => {
    expect(observationOf(online)).toMatchObject({ state: 'online', reachable: true });
    expect(observationOf(online)).not.toHaveProperty('abnormal');
    expect(observationOf({ ...online, host: { online: false, reconnecting: true }, reports: undefined })).toMatchObject({ state: 'offline', reason: 'reconnecting', reachable: false });
    expect(observationOf({ ...online, host: { online: false, reconnecting: true }, reports: undefined })).not.toHaveProperty('abnormal');
    expect(observationOf(withSession({ state: 'running', changedAt: NOW - PRESENCE_STUCK_WORKING_MS + 1, resident: true }))).not.toHaveProperty('abnormal');
  });
  it('marks each way a bot is offline abnormal, and says which Host cannot be asked', () => {
    expect(observationOf({ ...online, host: { online: false }, reports: undefined })).toMatchObject({ state: 'offline', reason: 'host_offline', abnormal: 'offline', reachable: false, reasonWords: 'The Host is offline.' });
    expect(observationOf({ ...online, host: { online: false, uninstalled: true }, reports: undefined })).toMatchObject({ reason: 'host_uninstalled', abnormal: 'offline', reachable: false });
    expect(observationOf({ ...online, providerAvailable: false })).toMatchObject({ reason: 'provider_unavailable', abnormal: 'offline', reachable: true, reasonWords: 'claude is not available on the Host.' });
    expect(observationOf(withSession({ state: 'idle', changedAt: NOW, resident: false, openFailure: 'native_unresponsive' }))).toMatchObject({ reason: 'open_failed', failure: 'native_unresponsive', abnormal: 'offline', reachable: true });
  });
  it('marks a turn running with no change for too long as working with no progress', () => {
    expect(observationOf(withSession({ state: 'running', changedAt: NOW - PRESENCE_STUCK_WORKING_MS, resident: true }))).toMatchObject({ state: 'working', abnormal: 'stuck_working', hostId: 'mac' });
  });
  it('marks a stale request only after it has been shown for a while', () => {
    const waiting = { state: 'waiting' as const, changedAt: NOW - 10_000, resident: true, staleWaiting: true };
    expect(observationOf(withSession(waiting))).not.toHaveProperty('abnormal');
    expect(observationOf(withSession(waiting, { staleSince: NOW - PRESENCE_STALE_WAITING_MS + 1 }))).not.toHaveProperty('abnormal');
    expect(observationOf(withSession(waiting, { staleSince: NOW - PRESENCE_STALE_WAITING_MS }))).toMatchObject({ state: 'needs_you', abnormal: 'stale_needs_you' });
    expect(observationOf(withSession({ ...waiting, staleWaiting: false }, { staleSince: 0 }))).not.toHaveProperty('abnormal');
  });
  it('words a reason with codes only, an unknown failure code generally', () => {
    expect(reasonWords({ reason: 'open_failed', failure: 'something_new' })).toBe('The session could not be opened.');
    expect(reasonWords({ reason: 'open_failed', failure: 'native_unresponsive' })).toMatch(/stopped answering/);
    expect(reasonWords({ abnormal: 'stuck_working' }, 45 * 60_000)).toBe('A turn has made no progress for 45 minutes.');
  });
});
