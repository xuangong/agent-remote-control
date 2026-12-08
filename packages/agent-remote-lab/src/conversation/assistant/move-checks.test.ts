import { describe, expect, it } from 'vitest';
import { MOVE_COOLDOWN_MS, moveRefusal } from '@orchardworks/agent-remote-protocol';
import { MOVE_REFUSAL_VECTORS } from '@orchardworks/agent-remote-protocol/testing';
import { moveChecks } from './move-checks.js';

const NOW = 100 * MOVE_COOLDOWN_MS;
const linux = { id: 'linux', name: 'Linux', online: true, providers: [{ providerId: 'claude', displayName: 'Claude Code' }, { providerId: 'codex', displayName: 'Codex' }] };
const status = { botId: 'b_1', current: { hostId: 'mac', providerId: 'claude' }, moves: [] };

describe('the move dialog\'s checks', () => {
  it('reads the shared rule: the page and the Relay refuse with the same codes', () => {
    // Each row the page can express gives the same answer through the page's facts.
    for (const row of MOVE_REFUSAL_VECTORS.filter(row => !row.facts.target?.overloaded && row.facts.sourceJournal && !row.facts.active)) {
      const host = row.facts.target ? { ...linux, online: row.facts.target.online, providers: row.facts.target.providerPresent ? linux.providers : [] } : undefined;
      const checked = moveChecks({ now: row.facts.now, status: { ...status, current: row.facts.same ? { hostId: 'linux', providerId: 'claude' } : status.current,
        moves: row.facts.lastMoveAt === undefined ? [] : [{ at: row.facts.lastMoveAt, by: 'person', from: { hostId: 'a', providerId: 'claude', nativeSessionId: 'x' }, to: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'y' } }] },
        host, providerId: 'claude', activity: row.facts.activity, ...(row.facts.targetReady === undefined ? {} : { readiness: { ready: row.facts.targetReady, checks: [] } }) });
      expect(checked.refusal, row.name).toBe(moveRefusal(row.facts));
    }
  });

  it('lists each check as passed or not', () => {
    expect(moveChecks({ now: NOW, status, host: linux, providerId: 'codex', activity: 'idle' })).toEqual({ refusal: undefined,
      checks: [{ key: 'online', ok: true }, { key: 'provider', ok: true }, { key: 'idle', ok: true }, { key: 'cooldown', ok: true }] });
    const blocked = moveChecks({ now: NOW, status: { ...status, moves: [{ at: NOW - 1, by: 'person', from: { hostId: 'a', providerId: 'claude', nativeSessionId: 'x' }, to: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'y' } }] },
      host: { ...linux, online: false }, providerId: 'pi', activity: 'working' });
    expect(blocked.refusal).toBe('move_cooldown');
    expect(blocked.checks.map(check => check.ok)).toEqual([false, false, false, false]);
  });
});
