import { describe, expect, it } from 'vitest';
import { applyGroupOperation, createWindowView, hasBotAppearance, hasWindowAppearance, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { appearanceChoices, showAssistantOperation } from './group-appearance.js';

const binding = (id: string) => ({ hostId: 'host', providerId: 'claude', nativeSessionId: id, title: id });
const view = (id: string) => createWindowView(id, binding(id), 'primary');
const section = (extra: Partial<WindowGroup> = {}, members: Record<string, { hidden?: true }> = {}): WindowGroup => ({
  window: { schemaVersion: 3, id: 'g', revision: 1, title: 'Work', views: [view('a'), view('b')], selectedPrimaryViewId: 'a', selectedViewId: 'a' },
  bots: { rank: 'm', members }, ...extra });
const windowOnly = (): WindowGroup => { const { bots: _bots, ...rest } = section(); return rest; };
const choice = (group: WindowGroup, place: 'window' | 'chats') => appearanceChoices(group, 'r').find(item => item.place === place)!;

describe('where a group shows', () => {
  it('offers to hide the group in Window mode and in Chats while it shows in both', () => {
    const group = section();
    expect(choice(group, 'window')).toMatchObject({ shown: true, disabled: false, operation: { type: 'window.remove' } });
    expect(choice(group, 'chats')).toMatchObject({ shown: true, disabled: false, operation: { type: 'bots.hide' } });
  });
  it('keeps the group in at least one place: the only place left cannot be hidden', () => {
    const chatsOnly = section({ presentation: { window: false } });
    expect(hasWindowAppearance(chatsOnly)).toBe(false);
    expect(choice(chatsOnly, 'chats')).toMatchObject({ shown: true, disabled: true });
    expect(choice(chatsOnly, 'window')).toMatchObject({ shown: false, disabled: false, operation: { type: 'window.add' } });
    const windowOnlyGroup = section({ presentation: { bots: false } });
    expect(choice(windowOnlyGroup, 'window')).toMatchObject({ shown: true, disabled: true });
  });
  it('shows a group hidden in Chats again, adding its chat section at the rank first when it has none', () => {
    expect(choice(section({ presentation: { bots: false } }), 'chats')).toMatchObject({ shown: false, operation: { type: 'bots.show' } });
    const noSection = { ...windowOnly(), presentation: { bots: false as const } };
    expect(choice(noSection, 'chats')).toMatchObject({ shown: false, operation: { type: 'batch', operations: [{ type: 'bots.add', rank: 'r' }, { type: 'bots.show' }] } });
    // A group made in Window mode lists in Chats from the start.
    expect(choice(windowOnly(), 'chats')).toMatchObject({ shown: true });
  });
  it('every offered change leaves the group in some place', () => {
    for (const group of [section(), section({ presentation: { bots: false } }), section({ presentation: { window: false } }), windowOnly()]) {
      for (const item of appearanceChoices(group, 'r').filter(entry => !entry.disabled)) {
        const next = applyGroupOperation(group, item.operation);
        expect(hasBotAppearance(next) || hasWindowAppearance(next)).toBe(true);
      }
    }
  });
});

describe('showing a hidden assistant in Chats', () => {
  it('clears the bot\'s own hidden mark, and a hidden group is shown in the same change', () => {
    const own = section({}, { b: { hidden: true } });
    const operation = showAssistantOperation(own, 'b', 'r');
    expect(operation).toMatchObject({ type: 'bot.update', viewId: 'b' });
    expect(hasBotAppearance(applyGroupOperation(own, operation!))).toBe(true);
    const inHiddenGroup = section({ presentation: { bots: false } }, { b: { hidden: true } });
    expect(showAssistantOperation(inHiddenGroup, 'b', 'r')).toMatchObject({ type: 'batch' });
  });
  it('has nothing to do for an assistant that already shows, or a view that is no assistant', () => {
    expect(showAssistantOperation(section(), 'a', 'r')).toBeUndefined();
    expect(showAssistantOperation(section(), 'missing', 'r')).toBeUndefined();
  });
});
