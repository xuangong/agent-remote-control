import { describe, expect, it } from 'vitest';
import { NOT_RESPONDING_AFTER_MS, peerStatus, peerStatusOut, spanText, type PeerFacts } from './peer-status.js';

const facts = (patch: Partial<PeerFacts> = {}): PeerFacts => ({ now: 1_000_000, hostOnline: true, paused: false, waitingOnPerson: false, activity: 'idle', queued: 0, ...patch });

describe('peer status', () => {
  it('is available for an idle bot on an online Host', () => {
    expect(peerStatus(facts())).toEqual({ state: 'available', queued: 0 });
  });
  it('says how long a turn has run', () => {
    expect(peerStatus(facts({ activity: 'busy', activitySince: 1_000_000 - 90_000 }))).toEqual({ state: 'working', forMs: 90_000, queued: 0 });
  });
  it('says since when the Host is offline, whatever the bot was doing', () => {
    expect(peerStatus(facts({ hostOnline: false, offlineSince: 400_000, activity: 'busy', waitingOnPerson: true, paused: true }))).toEqual({ state: 'offline', forMs: 600_000, queued: 0 });
    expect(peerStatus(facts({ hostOnline: false })).forMs).toBeUndefined();
  });
  describe('an uninstalled Host', () => {
    it('is uninstalled, not offline, counted from the uninstall, whatever the bot was doing', () => {
      expect(peerStatus(facts({ hostOnline: false, offlineSince: 400_000, hostUninstalledAt: 700_000, activity: 'busy', waitingOnPerson: true, paused: true, queued: 1 })))
        .toEqual({ state: 'uninstalled', forMs: 300_000, queued: 1 });
      expect(peerStatusOut(peerStatus(facts({ hostOnline: false, hostUninstalledAt: 1_000_000 - 3 * 3_600_000 })))).toEqual({ status: 'uninstalled', for: '3 h', queued_input: 0 });
    });
  });
  it('is paused when the person paused it, even in a turn', () => {
    expect(peerStatus(facts({ paused: true, activity: 'busy', waitingOnPerson: true })).state).toBe('paused');
  });
  it('waits on the person for a pending approval or question', () => {
    expect(peerStatus(facts({ waitingOnPerson: true, activity: 'busy', activitySince: 999_000 }))).toEqual({ state: 'waiting on the person', forMs: 1000, queued: 0 });
  });
  it('is not responding when input stayed unpicked past the bound and no turn runs', () => {
    const at = 1_000_000 - NOT_RESPONDING_AFTER_MS;
    expect(peerStatus(facts({ queued: 2, oldestQueuedAt: at }))).toEqual({ state: 'not responding', forMs: NOT_RESPONDING_AFTER_MS, queued: 2 });
    expect(peerStatus(facts({ queued: 2, oldestQueuedAt: at + 1 })).state).toBe('available');
    expect(peerStatus(facts({ queued: 2, oldestQueuedAt: at, activity: 'unknown' })).state).toBe('not responding');
  });
  it('is working, not unresponsive, while a turn runs and input waits for its end', () => {
    expect(peerStatus(facts({ queued: 3, oldestQueuedAt: 0, activity: 'busy' }))).toMatchObject({ state: 'working', queued: 3 });
  });
  it('reads as short words for a bot', () => {
    expect(peerStatusOut({ state: 'working', forMs: 12 * 60_000, queued: 1 })).toEqual({ status: 'working', for: '12 min', queued_input: 1 });
    expect(peerStatusOut({ state: 'available', queued: 0 })).toEqual({ status: 'available', queued_input: 0 });
    expect([45_000, 3_600_000 * 3, 3_600_000 * 72].map(spanText)).toEqual(['45 s', '3 h', '3 days']);
  });
});
