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
