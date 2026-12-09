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
    expect(peerStatus(facts({ hostOnline: false, offlineSince: 400_000, activity: 'busy', waitingOnPerson: true, paused: true }))).toEqual({ state: 'offline', reason: 'host_offline', forMs: 600_000, queued: 0 });
    expect(peerStatus(facts({ hostOnline: false })).forMs).toBeUndefined();
  });
  describe('an uninstalled Host', () => {
    it('is uninstalled, not offline, counted from the uninstall, whatever the bot was doing', () => {
      expect(peerStatus(facts({ hostOnline: false, offlineSince: 400_000, hostUninstalledAt: 700_000, activity: 'busy', waitingOnPerson: true, paused: true, queued: 1 })))
        .toEqual({ state: 'uninstalled', reason: 'host_uninstalled', forMs: 300_000, queued: 1 });
      expect(peerStatusOut(peerStatus(facts({ hostOnline: false, hostUninstalledAt: 1_000_000 - 3 * 3_600_000 })))).toEqual({ status: 'uninstalled', reason: 'host_uninstalled', for: '3 h', queued_input: 0 });
    });
  });
  describe('a bot that can be woken and one that cannot', () => {
    it('is dormant when its Host reports the runtime is not open, and available when it is open or the Host does not say', () => {
      expect(peerStatus(facts({ resident: false }))).toEqual({ state: 'dormant', queued: 0 });
      expect(peerStatus(facts({ resident: true }))).toEqual({ state: 'available', queued: 0 });
      expect(peerStatus(facts())).toEqual({ state: 'available', queued: 0 });
      expect(peerStatusOut(peerStatus(facts({ resident: false })))).toEqual({ status: 'dormant', queued_input: 0 });
    });
    it('is working, waiting on the person or paused before it is dormant: residency only splits an otherwise available bot', () => {
      expect(peerStatus(facts({ resident: false, activity: 'busy' })).state).toBe('working');
      expect(peerStatus(facts({ resident: false, waitingOnPerson: true })).state).toBe('waiting on the person');
      expect(peerStatus(facts({ resident: false, paused: true })).state).toBe('paused');
    });
    it('is offline with the reason when its provider is not available on the Host', () => {
      expect(peerStatus(facts({ providerUnavailable: true, resident: false }))).toEqual({ state: 'offline', reason: 'provider_unavailable', queued: 0 });
      expect(peerStatusOut(peerStatus(facts({ providerUnavailable: true })))).toEqual({ status: 'offline', reason: 'provider_unavailable', queued_input: 0 });
    });
    it('is offline with the code of the failure that stopped its session opening, and available again once an open works (the failure clears)', () => {
      expect(peerStatus(facts({ openFailure: 'native_unresponsive', resident: false }))).toEqual({ state: 'offline', reason: 'native_unresponsive', queued: 0 });
      expect(peerStatus(facts({ resident: false })).state).toBe('dormant');
      expect(peerStatus(facts({ openFailure: 'native_unresponsive', resident: true })).state).toBe('available');
    });
    it('puts the Host before the provider before the open failure before paused, and a Host that is back clears the Host reason', () => {
      expect(peerStatus(facts({ hostOnline: false, providerUnavailable: true, openFailure: 'x', paused: true })).reason).toBe('host_offline');
      expect(peerStatus(facts({ providerUnavailable: true, openFailure: 'x', paused: true })).reason).toBe('provider_unavailable');
      expect(peerStatus(facts({ openFailure: 'x', paused: true })).reason).toBe('x');
      expect(peerStatus(facts({ paused: true })).state).toBe('paused');
    });
    it('is reconnecting, not offline, during the grace, and carries no reason', () => {
      expect(peerStatus(facts({ hostOnline: false, hostReconnecting: true }))).toEqual({ state: 'reconnecting', queued: 0 });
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
  it('is held, not unresponsive, while only normal messages wait for an idle bot\'s next turn, and says how long until they go by themselves', () => {
    // Held input is counted as queued but has no oldest deliverable input: it waits by design.
    expect(peerStatus(facts({ queued: 1, heldUntil: 1_000_000 + 20 * 60_000 }))).toEqual({ state: 'held (normal priority)', leftMs: 20 * 60_000, queued: 1 });
    expect(peerStatusOut(peerStatus(facts({ queued: 1, heldUntil: 1_000_000 + 20 * 60_000 })))).toEqual({ status: 'held (normal priority)', left: '20 min', queued_input: 1 });
    // Deliverable input that stays unpicked still means the bot does not answer, whatever else is held.
    expect(peerStatus(facts({ queued: 2, oldestQueuedAt: 1_000_000 - NOT_RESPONDING_AFTER_MS, heldUntil: 1_000_000 + 60_000 })).state).toBe('not responding');
    expect(peerStatus(facts({ queued: 1, heldUntil: 1_000_000 + 60_000, activity: 'busy' })).state).toBe('working');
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
