import { expect, it } from 'vitest';
import { createWindowView, type WindowGroup, type WindowView } from '@orchardworks/agent-remote-protocol';
import { projectBotRoster } from './bot-roster.js';
import { subagentParent } from './subagent-parent.js';

const binding = (id: string, parent?: string) => ({ hostId: 'host', providerId: 'claude', nativeSessionId: id, title: id, ...(parent ? { parentNativeSessionId: parent } : {}) });
const group = (views: WindowView[]): WindowGroup => ({ window: { schemaVersion: 3, id: 'g', revision: 0, title: 'g', views, selectedPrimaryViewId: 'lead', selectedViewId: 'lead' }, bots: { rank: 'm', members: {} } });
const rows = (activity: 'running' | 'idle') => projectBotRoster([group([createWindowView('lead', binding('lead'), 'primary'), { ...createWindowView('kid', binding('review', 'lead'), 'attached'), attachedTo: 'lead' }])], [],
  { status: session => session.nativeSessionId === 'review' ? activity : 'idle' }).sections[0]!.rows;

it('finds the bot a saved subagent hangs under, its place, its name and the subagent\'s state', () => {
  const parent = subagentParent(rows('running'), { hostId: 'host', providerId: 'claude', nativeSessionId: 'review', parentNativeSessionId: 'lead' });
  expect(parent).toEqual({ place: { kind: 'bot', groupId: 'g', viewId: 'lead' }, name: expect.any(String), state: 'working' });
  expect(parent!.name).toBe(rows('idle')[0]!.name);
});

it('finds the bot that shows the parent session when the subagent is not saved, with no state', () => {
  const parent = subagentParent(rows('idle'), { hostId: 'host', providerId: 'claude', nativeSessionId: 'other', parentNativeSessionId: 'lead' });
  expect(parent).toMatchObject({ place: { kind: 'bot', viewId: 'lead' } });
  expect(parent).not.toHaveProperty('state');
});

it('has no parent bot for a subagent whose parent no bot shows', () => {
  expect(subagentParent(rows('idle'), { hostId: 'host', providerId: 'claude', nativeSessionId: 'other', parentNativeSessionId: 'nobody' })).toBeUndefined();
});
