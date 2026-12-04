import { expect, it } from 'vitest';
import { applyGroupOperation, createWindowView, isBotView, type WindowGroup, type WindowView } from '@orchardworks/agent-remote-protocol';
import { cleanupOperations, straySubagents } from './subagent-cleanup.js';

const binding = (id: string, parent?: string) => ({ hostId: 'host', providerId: 'codex', nativeSessionId: id, title: id, ...(parent ? { parentNativeSessionId: parent } : {}) });
const group = (id: string, views: WindowView[]): WindowGroup => ({ window: { schemaVersion: 3, id, revision: 0, title: id, views, selectedPrimaryViewId: views.find(view => view.placement === 'primary')?.id ?? null, selectedViewId: views[0]?.id ?? null },
  bots: { rank: 'm', members: {} } });
const name = (groupId: string, viewId: string) => `${groupId}/${viewId}`;
const attached = (id: string, parent: string, to: string): WindowView => ({ ...createWindowView(id, binding(id, parent), 'attached'), attachedTo: to });

it('lists a subagent saved as a bot with its parent bot, and leaves attached subagents and ordinary bots alone', () => {
  const groups = [group('a', [createWindowView('lead', binding('lead'), 'primary'), attached('ok', 'lead', 'lead'), createWindowView('stray', binding('worker', 'lead'), 'primary')]),
    group('b', [createWindowView('far', binding('far-worker', 'lead'), 'primary'), createWindowView('deep', binding('deep', 'worker'), 'primary'), createWindowView('orphan', binding('orphan', 'gone'), 'primary')])];
  expect(straySubagents(groups, name).map(item => [item.groupId, item.viewId, item.parent?.viewId])).toEqual([['a', 'stray', 'lead'], ['b', 'far', 'lead'], ['b', 'deep', 'lead'], ['b', 'orphan', undefined]]);
  expect(straySubagents(groups, name)[0]!.parent!.name).toBe('a/lead');
});

it('leaves out groups that Chats does not show and cycles of parents', () => {
  const hidden = { ...group('h', [createWindowView('x', binding('x', 'y'), 'primary')]), presentation: { bots: false as const } };
  const loop = group('l', [createWindowView('p', binding('p', 'q'), 'primary'), createWindowView('q', binding('q', 'p'), 'primary')]);
  expect(straySubagents([hidden], name)).toEqual([]);
  expect(straySubagents([loop], name).map(item => item.parent)).toEqual([undefined, undefined]);
});

it('turns a stray back into an attached subagent of its parent, or removes it when it has none', () => {
  const groups = [group('a', [createWindowView('lead', binding('lead'), 'primary'), createWindowView('stray', binding('worker', 'lead'), 'primary')]),
    group('b', [createWindowView('own', binding('own'), 'primary'), createWindowView('orphan', binding('orphan', 'gone'), 'primary')])];
  const plan = cleanupOperations(straySubagents(groups, name), () => 'adopted');
  let result = groups;
  for (const step of plan) result = result.map(item => item.window.id === step.groupId ? applyGroupOperation(item, step.operation) : item);
  const a = result[0]!.window.views, b = result[1]!.window.views;
  expect(a.map(view => [view.id, view.placement, view.attachedTo])).toEqual([['lead', 'primary', undefined], ['adopted', 'attached', 'lead']]);
  expect(a.filter(isBotView).map(view => view.id)).toEqual(['lead']);
  expect(b.map(view => view.id)).toEqual(['own']);
  expect(straySubagents(result, name)).toEqual([]);
});

const work = (id: string, bot: string, extra: Partial<ReturnType<typeof binding>> = {}) => ({ ...binding(id), subSessionOf: { hostId: 'host', providerId: 'codex', nativeSessionId: bot }, ...extra });

it('lists a sub-session saved as a plain view with its bot, a subagent of one under the same bot, and leaves attached work sessions alone', () => {
  const groups = [group('a', [createWindowView('lead', binding('lead'), 'primary'), { ...createWindowView('ok', work('built', 'lead'), 'attached'), attachedTo: 'lead' },
      createWindowView('yam', work('yam-session', 'lead'), 'primary'), createWindowView('deep', binding('deep', 'yam-session'), 'primary')]),
    group('b', [createWindowView('orphan', work('orphan', 'gone'), 'primary')])];
  const items = straySubagents(groups, name);
  expect(items.map(item => [item.kind, item.groupId, item.viewId, item.parent?.viewId])).toEqual([['work', 'a', 'yam', 'lead'], ['subagent', 'a', 'deep', 'lead'], ['work', 'b', 'orphan', undefined]]);
  expect(items[0]!.parent!.name).toBe('a/lead');
});

it('turns a stray work session back into an attached work session of its bot, or removes it when its bot is gone', () => {
  const groups = [group('a', [createWindowView('lead', binding('lead'), 'primary'), createWindowView('yam', work('yam-session', 'lead'), 'primary')]),
    group('b', [createWindowView('orphan', work('orphan', 'gone'), 'primary'), createWindowView('own', binding('own'), 'primary')])];
  let result = groups;
  for (const step of cleanupOperations(straySubagents(groups, name), () => 'adopted')) result = result.map(item => item.window.id === step.groupId ? applyGroupOperation(item, step.operation) : item);
  expect(result[0]!.window.views.map(view => [view.id, view.placement, view.attachedTo, view.binding?.subSessionOf?.nativeSessionId])).toEqual([['lead', 'primary', undefined, undefined], ['adopted', 'attached', 'lead', 'lead']]);
  expect(result[1]!.window.views.map(view => view.id)).toEqual(['own']);
  expect(straySubagents(result, name)).toEqual([]);
});
