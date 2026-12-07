import { describe, expect, it, vi } from 'vitest';
import type { Team } from '@orchardworks/agent-remote-protocol';
import { endedWorkSessions, unopenableSessions } from './ended-work-sessions.js';

const member = (nativeSessionId: string) => ({ id: nativeSessionId, hostId: 'mac', providerId: 'codex', nativeSessionId });
const sub = (worker: string, state: string, updatedAt: number, extra: Record<string, unknown> = {}) =>
  ({ id: `t-${worker}-${state}`, members: [member(worker), member('chief')], task: { title: worker, state, updatedAt, ...extra } }) as unknown as Team;
const at = (nativeSessionId: string) => ({ hostId: 'mac', providerId: 'codex', nativeSessionId });

describe('ended work sessions', () => {
  it('names when a sub-session\'s session ended, and nothing for one that lasts, a Side or another session', () => {
    const ended = endedWorkSessions([sub('done', 'ended', 50), sub('busy', 'working', 60), sub('side', 'ended', 70, { startedBy: 'person' })]);
    expect(ended.endedAt(at('done'))).toBe(50);
    expect(ended.endedAt(at('busy'))).toBeUndefined();
    expect(ended.endedAt(at('side'))).toBeUndefined();
    expect(ended.endedAt(at('chief'))).toBeUndefined();
    expect(endedWorkSessions(undefined).endedAt(at('done'))).toBeUndefined();
  });

  it('is not ended while another sub-session still works in the same session', () => {
    expect(endedWorkSessions([sub('again', 'ended', 50), sub('again', 'idle', 80)]).endedAt(at('again'))).toBeUndefined();
  });

  it('records once that an ended session cannot be opened and tells its rows', () => {
    const told = vi.fn(), stop = unopenableSessions.subscribe(told), before = unopenableSessions.version();
    expect(unopenableSessions.has(at('lost'))).toBe(false);
    unopenableSessions.add(at('lost')); unopenableSessions.add(at('lost'));
    expect(unopenableSessions.has(at('lost'))).toBe(true);
    expect(told).toHaveBeenCalledTimes(1);
    expect(unopenableSessions.version()).toBe(before + 1);
    stop();
  });
});
