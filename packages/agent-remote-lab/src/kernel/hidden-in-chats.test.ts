import { describe, expect, it } from 'vitest';
import { createWindowView, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { projectBotRoster } from './bot-roster.js';
import { groupSections } from './assistant-groups.js';
import { hiddenInChats } from './hidden-in-chats.js';

const binding = (id: string) => ({ hostId: 'host', providerId: 'recorded', nativeSessionId: id, title: id });
const group = (id: string, viewIds: string[], rank = 'm'): WindowGroup => ({
  window: { schemaVersion: 3, id, revision: 0, title: id, views: viewIds.map(viewId => createWindowView(viewId, binding(viewId), 'primary')), selectedPrimaryViewId: viewIds[0] ?? null, selectedViewId: viewIds[0] ?? null },
  bots: { rank, members: {} } });
const sections = (groups: WindowGroup[]) => groupSections(projectBotRoster(groups, [], { status: () => 'idle', everyone: true }), groups, { order: 'roster', defaultTitle: 'Ungrouped', keepEmpty: true });

describe('what Chats keeps out of sight', () => {
  it('lists the groups hidden in Chats and the assistants hidden in groups that show', () => {
    const shown = group('shown', ['a', 'b']); shown.bots!.members.b = { hidden: true };
    const hiddenGroup = { ...group('hidden-group', ['c', 'd'], 'n'), presentation: { bots: false as const } };
    const result = hiddenInChats(sections([shown, hiddenGroup]));
    expect(result.groups.map(item => item.groupId)).toEqual(['hidden-group']);
    expect(result.groups[0]!.rows).toHaveLength(2);
    expect(result.assistants.map(row => row.viewId)).toEqual(['b']);
    // A group counts once, however many assistants it holds; its assistants are not listed again.
    expect(result.count).toBe(2);
  });
  it('is empty, and counts nothing, when everything shows', () => {
    const result = hiddenInChats(sections([group('one', ['a']), group('two', ['b'], 'n')]));
    expect(result).toEqual({ groups: [], assistants: [], count: 0 });
  });
  it('does not list the default group or an empty group', () => {
    const empty = { ...group('empty', []), presentation: { bots: false as const } };
    expect(hiddenInChats(sections([empty])).groups.map(item => item.groupId)).toEqual(['empty']);
    expect(hiddenInChats([{ title: 'Ungrouped', rows: [] }]).count).toBe(0);
  });
});
