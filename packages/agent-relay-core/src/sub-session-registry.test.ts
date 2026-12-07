import { expect, it } from 'vitest';
import type { SavedTeam } from './team-delivery.js';
import { endedWorkSession, workParentOf } from './sub-session-registry.js';

const member = (role: 'leader' | 'requester', hostId: string, nativeSessionId?: string) => ({ id: `${role}-${nativeSessionId}`, hostId, providerId: 'codex', role, name: role, responsibility: '', creation: 'ready', activity: 'idle', summary: '', updatedAt: 0, ...(nativeSessionId ? { nativeSessionId } : {}) });
const task = (worker: string, owner: string | undefined, extra: Record<string, unknown> = {}) => ({ id: `t-${worker}`, task: { title: worker, ...extra }, members: [member('leader', 'mac', worker), member('requester', 'pc', owner)] }) as unknown as SavedTeam;
const at = (nativeSessionId: string, hostId = 'mac') => ({ hostId, providerId: 'codex', nativeSessionId });

it('names the bot session a task worker works for, by Host, provider and session', () => {
  const teams = [task('builder', 'lead')];
  expect(workParentOf(teams, at('builder'))).toEqual({ hostId: 'pc', providerId: 'codex', nativeSessionId: 'lead' });
  expect(workParentOf(teams, at('builder', 'elsewhere'))).toBeUndefined();
  expect(workParentOf(teams, { ...at('builder'), providerId: 'claude' })).toBeUndefined();
  expect(workParentOf(teams, at('lead'))).toBeUndefined();
});

it('names no bot for a Side the person started, a task whose owner is not known yet, or a session no task records', () => {
  expect(workParentOf([task('side', 'lead', { startedBy: 'person' })], at('side'))).toBeUndefined();
  expect(workParentOf([task('early', undefined)], at('early'))).toBeUndefined();
  expect(workParentOf([{ id: 'inbox', inbox: {}, members: [member('leader', 'mac', 'lead')] } as unknown as SavedTeam], at('lead'))).toBeUndefined();
  expect(workParentOf([], at('anything'))).toBeUndefined();
});

it('says a session is an ended sub-session\'s only when every task that records it as its worker ended', () => {
  expect(endedWorkSession([task('done', 'lead', { state: 'ended' })], at('done'))).toBe(true);
  expect(endedWorkSession([task('done', 'lead', { state: 'idle' })], at('done'))).toBe(false);
  expect(endedWorkSession([task('done', 'lead', { state: 'ended' }), { ...task('done', 'lead', { state: 'working' }), id: 'again' } as SavedTeam], at('done'))).toBe(false);
  expect(endedWorkSession([task('done', 'lead', { state: 'ended' })], at('done', 'elsewhere'))).toBe(false);
  expect(endedWorkSession([task('done', 'lead', { state: 'ended' })], at('lead'))).toBe(false);
  expect(endedWorkSession([], at('done'))).toBe(false);
});
