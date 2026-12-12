import type { TextIndex } from './text-index.js';
import type { JournalChanges, JournalItem } from './types.js';

/**
 * What the journal puts in a text index: the text of the messages people and agents wrote, and nothing else. Tool
 * calls, commands, their output, reasoning and the answers to questions are never indexed: they are where secrets and
 * machine output live, and nobody looks for a conversation by them.
 */
export function journalItemText(item: JournalItem): { text: string; at: number } | undefined {
  const body = item.body;
  if (!body) return undefined;
  const content = body.item;
  if (content.type !== 'user_message' && content.type !== 'assistant_message') return undefined;
  if (typeof content.text !== 'string' || !content.text.trim()) return undefined;
  const at = Date.parse(body.timestamp);
  return { text: content.text, at: Number.isFinite(at) ? at : 0 };
}

/** How the journal names the group a session's text counts against: the part of the store key before the first `:`, which is the Host. */
export const journalTextGroup = (sessionKey: string): string => {
  const end = sessionKey.indexOf(':');
  return end < 0 ? sessionKey : sessionKey.slice(0, end);
};

/** Puts one item's text, or removes the item when it carries no message text. An item whose body was evicted keeps what is indexed. */
export function indexJournalItem(index: TextIndex, sessionKey: string, item: JournalItem, group = journalTextGroup): void {
  if (!item.body) return;
  const text = journalItemText(item);
  if (text) index.put({ group: group(sessionKey), scope: sessionKey, key: item.itemKey, at: text.at, text: text.text });
  else index.remove(sessionKey, item.itemKey);
}

/**
 * Applies the changes a journal hands its store to the index, in the store's transaction. A session the index has not
 * seen whole (stored before the index existed) is filled from `stored` first, once; after that every change is applied
 * as it comes, and a replacement starts the session's documents again.
 */
export function applyJournalText(index: TextIndex, changes: JournalChanges, stored: () => JournalItem[], group = journalTextGroup): void {
  const sessionKey = changes.meta.sessionKey;
  if (changes.replaced) index.removeScope(sessionKey);
  else if (!index.indexed(sessionKey)) for (const item of stored()) indexJournalItem(index, sessionKey, item, group);
  for (const itemKey of changes.removed) index.remove(sessionKey, itemKey);
  for (const item of changes.upsert) indexJournalItem(index, sessionKey, item, group);
  index.markIndexed(sessionKey);
}

/** Indexes a stored session the index has not seen whole: a journal written before the index existed. */
export function backfillJournalText(index: TextIndex, sessionKey: string, items: readonly JournalItem[], group = journalTextGroup): void {
  if (index.indexed(sessionKey)) return;
  for (const item of items) indexJournalItem(index, sessionKey, item, group);
  index.markIndexed(sessionKey);
}
