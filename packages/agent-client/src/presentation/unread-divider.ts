import type { ProjectedTimelineEntry } from '@orchardworks/agent-remote-protocol';
import type { Turn } from './turns.js';

/**
 * What of a conversation was unread as it opened: the other side's messages after `after`, the read position the reader came with,
 * up to `until`, the latest message then. Both are times in milliseconds.
 */
export interface UnreadWindow { readonly after: number; readonly until: number }

/**
 * The message the "New messages" divider stands before: the first of the other side's messages the reader had not seen when the
 * conversation opened. Only the other side's messages count, and the reader's own message reads everything before it, whichever
 * device sent it: the candidates are the shown answers of the turn of the latest message to the assistant and of the turns after it,
 * dated after the read position and no later than the latest message at opening. A message that arrives while the conversation is
 * open never starts a divider. `turns` are the turns as shown (remarks among the answers where the process mode shows them so).
 */
export function firstUnreadEntry(turns: readonly Turn[], unread: UnreadWindow | undefined): ProjectedTimelineEntry | undefined {
  if (!unread) return undefined;
  let from = 0;
  for (let index = turns.length - 1; index >= 0; index--) if (turns[index]!.prompt) { from = index; break; }
  for (const turn of turns.slice(from)) for (const entry of turn.answer) {
    if (entry.item.type !== 'assistant_message') continue;
    const at = Date.parse(entry.timestamp);
    if (at > unread.after) return at <= unread.until ? entry : undefined;
  }
  return undefined;
}
