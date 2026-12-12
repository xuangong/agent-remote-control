import type {
  AgentTimelineItem, BackgroundActivity, CompleteItemInput, JournalHead, JournalItemInput, JournalRowInput, ResourceBinding, TimelineCollapse, TimelineSeqRange,
} from '@orchardworks/agent-remote-protocol';

/** The wire shapes the journal consumes and produces; the Host uplink carries them unchanged. */
export type { CompleteItemInput, JournalHead, JournalItemInput, JournalRowInput };

/** A row stamped with the journal's epoch and sequence; what subscribers receive live. */
export interface JournalRow {
  epoch: string;
  seq: number;
  itemKey: string;
  providerId: string;
  sourceKey: string;
  nativeRevision?: number;
  occurredAt: number;
  timestamp: string;
  turnId?: string;
  item: AgentTimelineItem;
  resources: ResourceBinding[];
}

/** The content of an item, which the journal may evict and fill again from the Host. */
export interface JournalBody {
  item: AgentTimelineItem;
  timestamp: string;
  collapsed: TimelineCollapse[];
  resources: ResourceBinding[];
}

/** One item of the session. Everything but the body is the journal's skeleton and is never evicted. */
export interface JournalItem {
  itemKey: string;
  providerId: string;
  turnId?: string;
  seqStart: number;
  seqEnd: number;
  sourceSeqRanges: TimelineSeqRange[];
  state: 'open' | 'complete';
  digest?: string;
  liveOnly: boolean;
  clientMessageId?: string;
  /** The background outcome of the item, kept while its body is evicted. */
  background?: BackgroundActivity;
  /** The rest of the body that is not reread from the Host, kept while the body is evicted, and the item's type (absent in data stored before it was recorded). */
  keptBody?: Omit<JournalBody, 'item'> & { itemType?: AgentTimelineItem['type'] };
  body: JournalBody | null;
  /** The body holds the item without its detail (`withoutDetail`), which a fill with the whole item restores; the digest is the whole item's. Absent when the body is whole or evicted. */
  detail?: 'host';
}

/** The publisher allowed to write: one Controller process (`publisherId`) on one uplink connection (`generation`). */
export interface JournalPublisher {
  publisherId: string;
  generation: number;
  /** The last publication applied; publications at or below it are duplicates. */
  watermark: number;
}

/** Identifies one publication: the publisher's connection and its monotonic publication number. */
export interface JournalPublication {
  publisherId: string;
  generation: number;
  sequence: number;
}

export interface JournalMeta {
  sessionKey: string;
  epoch: string;
  /** The sequence the next forward row receives. */
  nextSeq: number;
  /** The lowest sequence in use; older rows are prepended below it. */
  minSeq: number;
  publisher: JournalPublisher | null;
  /** Absent until the Controller publishes its first Snapshot. */
  head?: JournalHead;
  /** Set when a publication of the session was refused and its rows are missing; cleared by a replacement, which rebuilds the journal. */
  incomplete?: true;
  /** What the history backfill prepended to this journal, in UTF-8 bytes of the publications; it counts against the backfill budgets until a replacement starts the journal again. */
  backfillBytes?: number;
}

export interface JournalState {
  meta: JournalMeta;
  items: JournalItem[];
}

/** What changed since changes were last taken, for a store that writes incrementally. */
export interface JournalChanges {
  meta: JournalMeta;
  /** Removed first, then upserted: an item may be removed and appear again. */
  removed: string[];
  upsert: JournalItem[];
  /** True after a replacement: the store drops every item it holds for the session before the upserts. */
  replaced: boolean;
  /** An estimate of what the journal holds, in UTF-8 bytes, as `SessionJournal.residentBytes` measures it; the store records it per session. */
  bytes: number;
}

/** How a Controller's window joined the journal: nothing changed, items were appended at the end, or one replacement started a new epoch. */
export type SyncResult =
  | { outcome: 'unchanged' }
  | { outcome: 'appended'; rows: JournalRow[] }
  | { outcome: 'replaced'; epoch: string; reason: ReplacementReason };

/**
 * Why a window replaced the journal: it held no native item (`new`), it was missing rows (`incomplete`), the first item
 * that differs is open in the journal or in the window (`open_item`), or a complete item differs, is missing or is out of
 * order (`changed`).
 */
export type ReplacementReason = 'new' | 'incomplete' | 'open_item' | 'changed';

/** What a store reports about one stored journal without loading it. */
export interface JournalListing {
  sessionKey: string;
  hasHead: boolean;
  /** The estimate that came with the journal's latest changes. */
  bytes: number;
  /** What the history backfill prepended to the journal; absent in a listing that does not know it. */
  backfillBytes?: number;
}

/** What a store can do over many journals at once, by the prefix of their keys. */
export interface JournalCatalog {
  list(prefix: string): Promise<JournalListing[]>;
  deletePrefix(prefix: string): Promise<void>;
}

export class JournalFencedError extends Error {
  constructor(readonly sessionKey: string) {
    super(`A newer publisher owns the journal of ${sessionKey}.`);
    this.name = 'JournalFencedError';
  }
}

/** A publication skipped ahead of the journal's watermark: entries before it were lost, so the publisher must open the journal again. */
export class JournalSequenceGapError extends Error {
  constructor(readonly sequence: number, readonly watermark: number) {
    super(`Publication ${sequence} skips ahead of the watermark ${watermark}.`);
    this.name = 'JournalSequenceGapError';
  }
}

/** A publication the journal cannot apply: an unknown item, a missing body, a changed type, a repeated key, a row that cannot be stamped, or a bad sequence. */
export class JournalInvalidPublicationError extends Error {
  constructor(readonly reason: string) {
    super(`Journal publication is invalid: ${reason}`);
    this.name = 'JournalInvalidPublicationError';
  }
}
