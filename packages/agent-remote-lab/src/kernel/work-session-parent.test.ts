import { expect, it } from 'vitest';
import { createWindowView, type WindowGroup, type WindowView } from '@orchardworks/agent-remote-protocol';
import { projectBotRoster } from './bot-roster.js';
import { workSessionParent } from './work-session-parent.js';

const binding = (id: string) => ({ hostId: 'host', providerId: 'claude', nativeSessionId: id, title: id });
const owner = { hostId: 'host', providerId: 'claude', nativeSessionId: 'lead' };
const group = (views: WindowView[]): WindowGroup => ({ window: { schemaVersion: 3, id: 'g', revision: 0, title: 'g', views, selectedPrimaryViewId: 'lead', selectedViewId: 'lead' }, bots: { rank: 'm', members: {} } });
const rows = (activity: 'running' | 'idle') => projectBotRoster([group([createWindowView('lead', binding('lead'), 'primary'),
  { ...createWindowView('kid', { ...binding('build'), subSessionOf: owner }, 'attached'), attachedTo: 'lead' }])], [], { status: session => session.nativeSessionId === 'build' ? activity : 'idle' }).sections[0]!.rows;

it('finds the bot a saved sub-session hangs under, its place, its name and the sub-session\'s state', () => {
  const parent = workSessionParent(rows('running'), { hostId: 'host', providerId: 'claude', nativeSessionId: 'build' });
  expect(parent).toEqual({ place: { kind: 'bot', groupId: 'g', viewId: 'lead' }, name: rows('idle')[0]!.name, state: 'working' });
});

it('finds the bot that shows the owner the Relay names when the sub-session is not saved, with no state, and none when no bot shows it', () => {
  const parent = workSessionParent(rows('idle'), { hostId: 'host', providerId: 'claude', nativeSessionId: 'other' }, owner);
  expect(parent).toMatchObject({ place: { kind: 'bot', viewId: 'lead' } });
  expect(parent).not.toHaveProperty('state');
  expect(workSessionParent(rows('idle'), { hostId: 'host', providerId: 'claude', nativeSessionId: 'other' }, { ...owner, nativeSessionId: 'nobody' })).toBeUndefined();
  expect(workSessionParent(rows('idle'), { hostId: 'host', providerId: 'claude', nativeSessionId: 'other' })).toBeUndefined();
});
