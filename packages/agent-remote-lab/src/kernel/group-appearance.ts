import { hasBotAppearance, hasWindowAppearance, type WindowGroup, type WindowGroupOperation } from '@orchardworks/agent-remote-protocol';
import { botPlaceForTile } from './workbench-mode.js';

/**
 * Where a group shows, Window mode and Chats: each place a group can leave while the other keeps it, so a group is never
 * visible nowhere. The Chats sidebar's group menu and its Hidden section make these changes; the Relay applies them.
 */
export interface AppearanceChoice {
  readonly place: 'window' | 'chats';
  /** The group shows in this place now; the choice is to hide it there. */
  readonly shown: boolean;
  /** Hiding here would leave the group in no place. */
  readonly disabled: boolean;
  readonly operation: WindowGroupOperation;
}

/** The two choices of a group, Window mode first; `rank` is where a group with no Chats section gets one. */
export function appearanceChoices(group: WindowGroup, rank: string): [AppearanceChoice, AppearanceChoice] {
  const inWindow = hasWindowAppearance(group);
  const inChats = hasBotAppearance(group);
  return [
    { place: 'window', shown: inWindow, disabled: inWindow && !inChats, operation: { type: inWindow ? 'window.remove' : 'window.add' } },
    { place: 'chats', shown: inChats, disabled: inChats && !inWindow,
      operation: inChats ? { type: 'bots.hide' } : group.bots ? { type: 'bots.show' } : { type: 'batch', operations: [{ type: 'bots.add', rank }, { type: 'bots.show' }] } },
  ];
}

/** The change that shows a hidden assistant in Chats again (itself, or its whole group); none when it already shows or is no assistant. */
export const showAssistantOperation = (group: WindowGroup, viewId: string, rank: string): WindowGroupOperation | undefined => botPlaceForTile(group, viewId, rank)?.edit;
