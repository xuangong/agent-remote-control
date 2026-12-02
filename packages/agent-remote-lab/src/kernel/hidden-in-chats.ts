import { hasBotAppearance, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import type { BotRow } from './bot-roster.js';
import type { GroupSection } from './assistant-groups.js';

/** What Chats keeps out of sight, for its Hidden section. */
export interface HiddenInChats {
  /** Groups hidden in Chats, each with all of its assistants; a group is one entry however many it holds. */
  readonly groups: readonly GroupSection[];
  /** Assistants hidden on their own, in groups that show in Chats. */
  readonly assistants: readonly BotRow[];
  readonly count: number;
}

/** From the sections of the everyone projection (`hiddenInChats` marks what Chats leaves out). */
export function hiddenInChats(sections: readonly GroupSection[]): HiddenInChats {
  const groups = sections.filter(section => section.groupId && section.hiddenInChats);
  const assistants = sections.filter(section => !section.hiddenInChats).flatMap(section => section.rows.filter(row => row.hiddenInChats));
  return { groups, assistants, count: groups.length + assistants.length };
}

/**
 * Whether Chats leaves anything out, read from the groups alone: the Hidden section's projection (everyone listed) is only worth
 * making when this is true, so a workbench that hides nothing pays for one roster projection per change, not two.
 */
export const anythingHiddenInChats = (groups: readonly WindowGroup[]): boolean =>
  groups.some(group => !hasBotAppearance(group) || Object.values(group.bots?.members ?? {}).some(member => member.hidden));
