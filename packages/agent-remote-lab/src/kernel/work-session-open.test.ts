import { expect, it } from 'vitest';
import { applyGroupOperation, createWindowView, isBotView, isWorkSessionView, type WindowGroup, type WindowView } from '@orchardworks/agent-remote-protocol';
import { openWorkSession } from './work-session-open.js';

const binding = (id: string) => ({ hostId: 'local', providerId: 'codex', nativeSessionId: id, title: id });
const group = (id: string, views: WindowView[]): WindowGroup => ({ window: { schemaVersion: 3, id, revision: 0, title: id, views, selectedPrimaryViewId: 'lead', selectedViewId: 'lead' }, bots: { rank: 'm', members: {} } });
const lead = () => createWindowView('lead', binding('lead'), 'primary');
const owner = { hostId: 'local', providerId: 'codex', nativeSessionId: 'lead' };
const child = { hostId: 'local', providerId: 'codex', nativeSessionId: 'builder', title: 'Builder' };

it('shows a sub-session as a session place and saves it as an attached work session view under its bot', () => {
  const groups = [group('g', [lead()])];
  const opened = openWorkSession(groups, owner, child, () => 'kid');
  expect(opened.place).toEqual({ kind: 'session', session: { hostId: 'local', providerId: 'codex', nativeSessionId: 'builder', title: 'Builder' } });
  const saved = applyGroupOperation(groups[0]!, opened.save!.operation);
  expect(opened.save!.groupId).toBe('g');
  expect(saved.window.views.map(view => [view.id, view.placement, view.attachedTo, view.binding?.subSessionOf?.nativeSessionId])).toEqual([['lead', 'primary', undefined, undefined], ['kid', 'attached', 'lead', 'lead']]);
  expect(saved.window.views.filter(isBotView).map(view => view.id)).toEqual(['lead']);
  expect(saved.window.views.filter(isWorkSessionView).map(view => view.id)).toEqual(['kid']);
});

it('saves nothing for a sub-session already saved under its bot, even as a loose view, and nothing when its bot is in no group', () => {
  const attached = { ...createWindowView('kid', { ...binding('builder'), subSessionOf: owner }, 'attached'), attachedTo: 'lead' };
  const loose = createWindowView('loose', { ...binding('builder'), subSessionOf: owner }, 'primary');
  expect(openWorkSession([group('g', [lead(), attached])], owner, child).save).toBeUndefined();
  expect(openWorkSession([group('g', [lead(), loose])], owner, child).save).toBeUndefined();
  expect(openWorkSession([group('g', [lead()])], { ...owner, nativeSessionId: 'gone' }, child).save).toBeUndefined();
});
