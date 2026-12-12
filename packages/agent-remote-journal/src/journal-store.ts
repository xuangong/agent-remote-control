import { applyJournalText, backfillJournalText } from './journal-text.js';
import { MemoryTextIndex, type TextIndex, type TextMatch } from './text-index.js';
import type { JournalCatalog, JournalChanges, JournalItem, JournalMeta, JournalState } from './types.js';

/** Searches the text of the messages a store holds. */
export interface JournalTextSearch {
  /** The messages of the sessions whose key starts with `prefix` that contain every word of `query`, newest first. */
  search(prefix: string, query: string, limit: number): Promise<TextMatch[]>;
}

/** How many sessions stored before the index existed one search indexes first, so an old store becomes searchable over a few searches and no search does unbounded work. */
export const JOURNAL_TEXT_BACKFILL_SESSIONS = 16;

/** Persists journals incrementally: the store applies the changes a journal hands out. */
export interface JournalStore {
  load(sessionKey: string): Promise<JournalState | undefined>;
  apply(changes: JournalChanges): Promise<void>;
  delete(sessionKey: string): Promise<void>;
  /** Present on a store that can list and delete journals by key prefix. */
  readonly catalog?: JournalCatalog;
  /** Present on a store that indexes the text of messages as it stores them. */
  readonly text?: JournalTextSearch;
}

export class MemoryJournalStore implements JournalStore {
  private readonly sessions = new Map<string, { meta: JournalMeta; items: Map<string, JournalItem>; bytes: number }>();

  readonly catalog: JournalCatalog = {
    list: async prefix => [...this.sessions]
      .filter(([sessionKey]) => sessionKey.startsWith(prefix))
      .map(([sessionKey, session]) => ({ sessionKey, hasHead: session.meta.head !== undefined, bytes: session.bytes, ...(session.meta.backfillBytes ? { backfillBytes: session.meta.backfillBytes } : {}) }))
      .sort((left, right) => (left.sessionKey < right.sessionKey ? -1 : left.sessionKey > right.sessionKey ? 1 : 0)),
    deletePrefix: async prefix => {
      for (const sessionKey of [...this.sessions.keys()]) if (sessionKey.startsWith(prefix)) this.sessions.delete(sessionKey);
      this.index.removePrefix(prefix);
    },
  };

  readonly text: JournalTextSearch = {
    search: async (prefix, query, limit) => {
      let budget = JOURNAL_TEXT_BACKFILL_SESSIONS;
      for (const [sessionKey, session] of this.sessions) {
        if (budget === 0) break;
        if (!sessionKey.startsWith(prefix) || this.index.indexed(sessionKey)) continue;
        backfillJournalText(this.index, sessionKey, [...session.items.values()]);
        budget--;
      }
      return this.index.search(prefix, query, limit);
    },
  };

  constructor(private readonly index: TextIndex = new MemoryTextIndex()) {}

  async load(sessionKey: string): Promise<JournalState | undefined> {
    const session = this.sessions.get(sessionKey);
    if (!session) return undefined;
    const items = [...session.items.values()].map(item => structuredClone(item)).sort((left, right) => left.seqStart - right.seqStart);
    return { meta: structuredClone(session.meta), items };
  }

  async apply(changes: JournalChanges): Promise<void> {
    const existing = this.sessions.get(changes.meta.sessionKey);
    const items = existing && !changes.replaced ? existing.items : new Map<string, JournalItem>();
    for (const key of changes.removed) items.delete(key);
    applyJournalText(this.index, changes, () => [...(existing?.items.values() ?? [])]);
    for (const item of changes.upsert) items.set(item.itemKey, structuredClone(item));
    this.sessions.set(changes.meta.sessionKey, { meta: structuredClone(changes.meta), items, bytes: changes.bytes });
  }

  async delete(sessionKey: string): Promise<void> {
    this.sessions.delete(sessionKey);
    this.index.removeScope(sessionKey);
  }
}
