import { expect, it } from 'vitest';
import { applyGroupOperation, createWindowView, isBotView, type WindowGroup, type WindowView } from '@orchardworks/agent-remote-protocol';
import { openSubagent } from './subagent-open.js';

const binding = (id: string, parent?: string) => ({ hostId: 'local', providerId: 'codex', nativeSessionId: id, title: id, ...(parent ? { parentNativeSessionId: parent } : {}) });
const group = (id: string, views: WindowView[]): WindowGroup => ({ window: { schemaVersion: 3, id, revision: 0, title: id, views, selectedPrimaryViewId: 'lead', selectedViewId: 'lead' }, bots: { rank: 'm', members: {} } });
const lead = () => createWindowView('lead', binding('lead'), 'primary');
const source = { providerId: 'codex', nativeSessionId: 'lead', agentId: 'agent-lead' };
const child = { nativeSessionId: 'review', title: 'Review transport' };

it('shows a subagent of a bot as a session carrying its parent and saves it as an attached view under that bot', () => {
  const groups = [group('g', [lead()])];
  const opened = openSubagent(groups, { kind: 'bot', groupId: 'g', viewId: 'lead' }, source, child, () => 'kid');
  expect(opened.place).toEqual({ kind: 'session', session: { hostId: 'local', providerId: 'codex', nativeSessionId: 'review', title: 'Review transport', parentNativeSessionId: 'lead', parentAgentId: 'agent-lead' } });
  const saved = applyGroupOperation(groups[0]!, opened.save!.operation);
  expect(opened.save!.groupId).toBe('g');
  expect(saved.window.views.map(view => [view.id, view.placement, view.attachedTo, view.binding?.parentNativeSessionId])).toEqual([['lead', 'primary', undefined, undefined], ['kid', 'attached', 'lead', 'lead']]);
  expect(saved.window.views.filter(isBotView).map(view => view.id)).toEqual(['lead']);
});

it('saves nothing for a subagent already saved under the bot, and nothing for a conversation that belongs to no bot', () => {
  const saved = group('g', [lead(), { ...createWindowView('kid', binding('review', 'lead'), 'attached'), attachedTo: 'lead' }]);
  expect(openSubagent([saved], { kind: 'bot', groupId: 'g', viewId: 'lead' }, source, child).save).toBeUndefined();
  expect(openSubagent([group('g', [lead()])], { kind: 'session', session: { providerId: 'codex', nativeSessionId: 'loose', title: 'loose' } }, { providerId: 'codex', nativeSessionId: 'loose' }, child).save).toBeUndefined();
});

it('saves a subagent of a subagent under the same bot, parented by the subagent', () => {
  const groups = [group('g', [lead(), { ...createWindowView('kid', binding('review', 'lead'), 'attached'), attachedTo: 'lead' }])];
  const opened = openSubagent(groups, { kind: 'session', session: { providerId: 'codex', nativeSessionId: 'review', title: 'Review' } }, { providerId: 'codex', nativeSessionId: 'review' },
    { nativeSessionId: 'evidence', title: 'Evidence' }, () => 'deep');
  const view = (opened.save!.operation as { view: WindowView }).view;
  expect([opened.save!.groupId, view.attachedTo, view.binding?.parentNativeSessionId]).toEqual(['g', 'lead', 'review']);
});
