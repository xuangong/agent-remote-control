import {
  bodyFromRow, JournalFencedError, JournalInvalidPublicationError, JournalSequenceGapError, SessionJournal, utf8ByteLength,
  type JournalHead, type JournalListing, type JournalPageRequest, type JournalPageResult, type JournalPublication, type JournalRow, type JournalStore, type ReplacementReason, type TextSnippet,
} from '@orchardworks/agent-remote-journal';
import { JOURNAL_MESSAGE_MAX_BYTES, type BackgroundActivity, type CompleteItemInput, type ProjectedTimelineEntry, type JournalPublishEntry, type JournalRefusalReason, type ResourceBinding, type TimelineCursor } from '@orchardworks/agent-remote-protocol';

import { JournalHeadIndex } from './journal-head-index.js';
import { systemIds, type RelayIds } from './relay-ids.js';

/** Journals kept in memory, for the whole Relay. */
const CACHE_MAX_JOURNALS = 64;
/** The estimated size of the journals kept in memory, for the whole Relay. */
const CACHE_MAX_BYTES = 128 * 1024 * 1024;
/** The safety bounds on growth a journal service has when its options give none. */
export const HOST_JOURNAL_LIMITS = {
  /** A session's estimated size above which a growing entry is refused once its bodies are evicted as far as they can be. */
  sessionBytes: 64 * 1024 * 1024,
  /** The estimated size of all journals of a Host above which a growing entry is refused. */
  hostBytes: 1024 * 1024 * 1024,
  /** Live-only items kept per session; beyond it the oldest complete ones are removed. An open one is never removed, so open items can keep the count above this. */
  liveOnlyItems: 2000,
  /** What the history backfill may prepend across all journals of a Host; a prepend with `backfill` over it is refused as any prepend over a quota. */
  backfillHostBytes: 256 * 1024 * 1024,
  /** What the history backfill may prepend to one session's journal. */
  backfillSessionBytes: 8 * 1024 * 1024,
} as const;
/** Turns whose bodies stay resident. */
const RETAIN_TURNS = 50;
/** Items whose bodies stay resident at least, so that the default tail of a conversation never needs a fill. */
const RETAIN_MIN_ITEMS = 200;

export interface HostJournalsOptions {
  store: JournalStore;
  /** Where the epochs of new journals and of replaced windows come from; defaults to the system's secure source. */
  ids?: RelayIds;
  /** How much the service keeps in memory; a journal is read from the store again when it is needed after it was dropped. */
  cache?: { maxJournals?: number; maxBytes?: number };
  /** Safety bounds on growth. They are not the retention policy. */
  limits?: { sessionBytes?: number; hostBytes?: number; liveOnlyItems?: number; backfillHostBytes?: number; backfillSessionBytes?: number };
  /**
   * The working set kept resident: the latest `turns` turns or the latest `minItems` items, whichever reaches further back.
   * A publication evicts the bodies that left the window since the last one; bodies filled back stay until a limit needs room.
   */
  retention?: { turns?: number; minItems?: number };
}

export interface JournalOpenOptions {
  /**
   * Asked inside the Host's queue: false means the connection that asked is gone, so the open is refused. The in-process
   * service asks again after it loads the journal, so it claims nothing; a partition proxy asks only before the call, so it
   * guarantees that nothing is announced to a gone connection, not that nothing is claimed.
   */
  allowed?(): boolean;
}

/** What a reader asks of the journal in the same step as a fill, so no publication comes between the fill and the page. */
export interface JournalReadRequest {
  request: JournalPageRequest;
  /** Whether the Host may still hold history older than the journal; asked inside the Host's queue. */
  olderBeyondJournal(): boolean;
}

export interface JournalOpened {
  generation: number;
  watermark: number;
}

/** The journal could not be opened, and no generation was claimed. */
export interface JournalOpenRefusal {
  refused: 'unavailable';
  /** The refusal took the session out of serving: the partition cannot take the Controller's journal, so the session's head is forgotten and its streams must read crude. */
  unserved?: true;
}

export interface JournalRefusal {
  sequence: number;
  reason: JournalRefusalReason;
}

/** What a subscriber of the session sees of a publication, in the order its entries were applied. */
export type JournalLiveEvent =
  /** An appended row; it is delivered live with its epoch and sequence. Corrections and prepended rows are never events. */
  | { kind: 'row'; row: JournalRow; itemSeqStart?: number }
  /** A replacement started a new epoch. */
  | { kind: 'replaced'; epoch: string }
  /** A head that was not already applied. */
  | { kind: 'head'; head: JournalHead }
  /** A resource binding was replaced in place; clients find the item by its epoch and sequence. */
  | { kind: 'rebound'; epoch: string; seq: number; previous: ResourceBinding; replacement: ResourceBinding }
  /** A background outcome was applied in place to the items of that background. */
  | { kind: 'outcome'; providerId: string; turnId?: string; background: BackgroundActivity; occurredAt: number };

/** The journal's cursor, and its head once the Controller has published one. */
export interface JournalStatus {
  cursor: TimelineCursor;
  head?: JournalHead;
  /** The journal's oldest item that is not live-only: where a request for older history starts. Absent when the journal has none. */
  oldestItemKey?: string;
}

export interface JournalPublished {
  /** What live subscribers see of the publication, in order. */
  events: JournalLiveEvent[];
  /** The last publication applied; everything up to it is stored. */
  watermark: number;
  /** The journal's cursor after the publication; absent when the session has no journal. */
  cursor?: TimelineCursor;
  /** Whether the journal has a head after the publication; absent when the session has no journal. */
  hasHead?: boolean;
  /** The journal's oldest item that is not live-only after the publication, where a history backfill prepends; absent when the journal has none or the session has no journal. */
  oldestItemKey?: string;
  /** The first entry the journal refused; entries before it are applied and stored. */
  refusal?: JournalRefusal;
  /** A quota refusal cleared the journal's head: the session is no longer served from it until a later head is published. */
  unserved?: true;
  /** Live-only items removed because the session passed its cap. */
  droppedLiveOnly?: true;
  /** How the Controller's window joined the journal, when the publication carried one. */
  window?: { bytes: number /* the window's encoded size */ } & ({ outcome: 'unchanged' | 'appended' } | { outcome: 'replaced'; reason: ReplacementReason });
  /** A quota refused prepended older history: nothing else changed, the journal stays served and complete, and older history for the session has ended. */
  prependRefused?: true;
}

/** Items of a session read by key: whole entries in the order asked, the keys whose detail the journal does not hold, and the keys it does not know. */
export interface JournalItems {
  entries: ProjectedTimelineEntry[];
  /** Known items whose body is evicted or without its detail: a fill from the Controller restores it. */
  hollow: string[];
  unknown: string[];
}

export interface JournalFilled {
  filled: string[];
  mismatched: string[];
  unknown: string[];
  /** Bodies that were not put back because the session, the Host or the cache has no room; they stay missing. */
  skipped?: string[];
  /** The page read in the same step as the fill, when the fill was asked with a read; undefined when the session has no journal. */
  page?: JournalPageResult;
}

/**
 * The session journals of the Hosts of one Relay. Journals are keyed by Host and session, loaded from the store when
 * first used, and changed only through this service. All work of one Host runs one call at a time, in the order the calls
 * were made, and a journal is stored before the call that changed it returns.
 */
export interface HostJournals {
  /**
   * Claims the session's journal for a publisher, creating it when needed, and fences every older generation. When
   * `options.allowed` says the connection is gone, nothing is claimed.
   */
  open(hostId: string, sessionKey: string, publisherId: string, options: JournalOpenOptions): Promise<JournalOpened | JournalOpenRefusal>;
  /** Applies entries in order and stores the changes before returning. */
  publish(hostId: string, sessionKey: string, generation: number, entries: readonly JournalPublishEntry[]): Promise<JournalPublished>;
  /**
   * Puts bodies the Host read again back into the journal, as far as the limits allow. With `read`, the page is read in the
   * same step, so no publication can come between the fill and the page.
   */
  fill(hostId: string, sessionKey: string, items: readonly CompleteItemInput[], read?: JournalReadRequest): Promise<JournalFilled>;
  /** A page of the session's journal, or undefined when it has none. */
  page(hostId: string, sessionKey: string, request: JournalPageRequest, olderBeyondJournal: boolean): Promise<JournalPageResult | undefined>;
  /** Reads items by key, in the Host's queue after the publications and fills before it; undefined when the session has no journal. */
  items(hostId: string, sessionKey: string, itemKeys: readonly string[]): Promise<JournalItems | undefined>;
  /** The cursor and head of the session's journal, or undefined when it has none. */
  status(hostId: string, sessionKey: string): Promise<JournalStatus | undefined>;
  /** Drops the journals cached for a Host; the store keeps them. */
  forget(hostId: string): Promise<void>;
  /** Whether the session has a journal head, answered from memory; undefined until the Host's sessions are loaded. */
  served(hostId: string, sessionKey: string): boolean | undefined;
  /**
   * The Host's sessions that have a journal head. Loads them for `served` when the Host was not loaded. It does not wait
   * for the Host's queue, and concurrent calls share one load.
   */
  servedSessions(hostId: string): Promise<string[]>;
  /** Loads the sessions with a head of every Host the store holds, so `served` never answers undefined. */
  loadAllServed(): Promise<void>;
  /**
   * A stream found the session without a head although `served` said it had one: forget it, so the client's reconnect is
   * read through the Controller instead of looping. A later publication that sets a head serves it again.
   */
  unserve(hostId: string, sessionKey: string): void;
  /**
   * The Controller of generation `generation` can no longer keep the session's journal current: clears the head, stores that,
   * and forgets the session in the head index, so it is read through the Controller until a later publication sets a head.
   * Undefined when the session has no journal, `generation` is not the publisher's, or the session must be opened again.
   * `unserved` is set only when a head was cleared.
   */
  unserveHead(hostId: string, sessionKey: string, generation: number): Promise<JournalPublished | undefined>;
  /**
   * Records how far the Host's history backfill reached (ms since the epoch; null: it is done). Kept in memory only: a Controller
   * sends it again after it reconnects.
   */
  setBackfillReach(hostId: string, reach: number | null): void;
  /** The latest reach the Host's Controller told, absent until it told one and while its backfill is done. */
  backfillReach(hostId: string): number | undefined;
  /** Deletes every journal of the Host, in the order of the Host's other calls. Repeating it is harmless. */
  deleteHost(hostId: string): Promise<void>;
  /**
   * The messages of the Host's journals that contain every word of `query`, newest first, at most `limit`, read in the
   * Host's queue after the publications before it. Empty when the store keeps no text index.
   */
  search(hostId: string, query: string, limit: number): Promise<JournalTextMatch[]>;
}

/** One message of a Host's journals that matches a search. */
export interface JournalTextMatch {
  sessionKey: string;
  itemKey: string;
  /** When the message was written, in ms since the epoch. */
  at: number;
  snippet: TextSnippet;
}

/** A growing entry the journal's limits do not allow. */
class JournalQuotaRefused extends Error {
  constructor(readonly limit: 'session' | 'host' | 'backfill') {
    super(`The journal is over its ${limit} limit.`);
    this.name = 'JournalQuotaRefused';
  }
}

/** An entry other than a window published while the journal is missing rows: it is refused on its own, and the publisher is not fenced. */
class JournalIncompleteRefused extends Error {
  constructor() {
    super('The journal is missing rows until a window rebuilds it.');
    this.name = 'JournalIncompleteRefused';
  }
}

function wholeNumber(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be a non-negative whole number.`);
  return value;
}

type Cached = { hostId: string; sessionKey: string; journal: SessionJournal; bytes: number };
/** Where a journal's retained window began after its last eviction, in the epoch it was measured in. */
type RetainedWindow = { epoch: string; start: number };
type HostUsage = { total: number; sessions: Map<string, number>; backfill: Map<string, number> };

export function createHostJournals(options: HostJournalsOptions): HostJournals {
  const { store } = options;
  const ids = options.ids ?? systemIds;
  const cacheLimits = {
    maxJournals: wholeNumber('Journal cache journals', options.cache?.maxJournals ?? CACHE_MAX_JOURNALS),
    maxBytes: wholeNumber('Journal cache bytes', options.cache?.maxBytes ?? CACHE_MAX_BYTES),
  };
  const limits = {
    sessionBytes: wholeNumber('Journal session bytes', options.limits?.sessionBytes ?? HOST_JOURNAL_LIMITS.sessionBytes),
    hostBytes: wholeNumber('Journal Host bytes', options.limits?.hostBytes ?? HOST_JOURNAL_LIMITS.hostBytes),
    liveOnlyItems: wholeNumber('Journal live-only items', options.limits?.liveOnlyItems ?? HOST_JOURNAL_LIMITS.liveOnlyItems),
    backfillHostBytes: wholeNumber('Journal Host backfill bytes', options.limits?.backfillHostBytes ?? HOST_JOURNAL_LIMITS.backfillHostBytes),
    backfillSessionBytes: wholeNumber('Journal session backfill bytes', options.limits?.backfillSessionBytes ?? HOST_JOURNAL_LIMITS.backfillSessionBytes),
  };
  /** Live-only items are carried by every replacement, so their bytes are capped to leave the room a window needs (one message, or half a small session). */
  const liveOnlyBytesMax = limits.sessionBytes - Math.min(JOURNAL_MESSAGE_MAX_BYTES, Math.floor(limits.sessionBytes / 2));
  const retainTurns = wholeNumber('Journal retained turns', options.retention?.turns ?? RETAIN_TURNS);
  const retainItems = wholeNumber('Journal retained items', options.retention?.minItems ?? RETAIN_MIN_ITEMS);
  /** The window of each loaded journal. A journal loaded again measures its window afresh and evicts nothing. */
  const windows = new WeakMap<SessionJournal, RetainedWindow>();
  const windowOf = (journal: SessionJournal): RetainedWindow => ({ epoch: journal.epoch, start: journal.windowStart(retainTurns, retainItems) });
  /** Least recently used first. */
  const cache = new Map<string, Cached>();
  let cacheBytes = 0;
  const chains = new Map<string, Promise<void>>();
  /** Sessions whose last publication failed to apply or store: nothing more is accepted until the session is opened again. */
  const needsReopen = new Set<string>();
  const heads = new JournalHeadIndex();
  const hostsLoaded = new Set<string>();
  const usage = new Map<string, HostUsage>();
  /** How far each Host's Controller says its history backfill reached; kept in memory, sent again by a Controller that reconnects. */
  const reaches = new Map<string, number>();
  const loading = new Map<string, Promise<void>>();
  const storeKey = (hostId: string, sessionKey: string) => `${hostId}:${sessionKey}`;
  const hostPrefix = (hostId: string) => `${hostId}:`;

  function serialized<T>(hostId: string, work: () => Promise<T>): Promise<T> {
    const result = (chains.get(hostId) ?? Promise.resolve()).then(work);
    const tail = result.then(() => undefined, () => undefined);
    chains.set(hostId, tail);
    void tail.then(() => { if (chains.get(hostId) === tail) chains.delete(hostId); });
    return result;
  }

  function drop(key: string): void {
    const entry = cache.get(key);
    if (!entry) return;
    cache.delete(key);
    cacheBytes -= entry.bytes;
  }

  function remember(hostId: string, sessionKey: string, journal: SessionJournal, bytes: number = journal.residentBytes()): void {
    const key = storeKey(hostId, sessionKey);
    drop(key);
    cache.set(key, { hostId, sessionKey, journal, bytes });
    cacheBytes += bytes;
  }

  /** Drops least recently used journals until the cache is within its bounds, but never the journal in use. */
  function trimCache(keepKey: string): void {
    for (const key of [...cache.keys()]) {
      if (cache.size <= cacheLimits.maxJournals && cacheBytes <= cacheLimits.maxBytes) return;
      if (key !== keepKey) drop(key);
    }
  }

  async function load(hostId: string, sessionKey: string, create: boolean): Promise<SessionJournal | undefined> {
    const key = storeKey(hostId, sessionKey);
    const cached = cache.get(key);
    if (cached) {
      cache.delete(key);
      cache.set(key, cached);
      return cached.journal;
    }
    const saved = await store.load(key);
    const journal = saved ? new SessionJournal(saved, ids.uuid) : create ? SessionJournal.create(key, ids.uuid(), ids.uuid) : undefined;
    if (journal) {
      windows.set(journal, windowOf(journal));
      remember(hostId, sessionKey, journal);
      trimCache(key);
    }
    return journal;
  }

  /** Writes what changed and returns the journal's estimated size; after a failed write the cached journal is ahead of the store, so it is dropped. */
  async function persist(hostId: string, sessionKey: string, journal: SessionJournal): Promise<number | undefined> {
    const changes = journal.takeChanges();
    if (!changes) return undefined;
    try { await store.apply(changes); }
    catch (error) { drop(storeKey(hostId, sessionKey)); throw error; }
    return changes.bytes;
  }

  function adopt(hostId: string, listing: readonly JournalListing[]): void {
    const sessions = new Map<string, number>();
    const backfill = new Map<string, number>();
    const withHead: string[] = [];
    let total = 0;
    for (const entry of listing) {
      const sessionKey = entry.sessionKey.slice(hostPrefix(hostId).length);
      sessions.set(sessionKey, entry.bytes);
      if (entry.backfillBytes) backfill.set(sessionKey, entry.backfillBytes);
      total += entry.bytes;
      if (entry.hasHead) withHead.push(sessionKey);
    }
    usage.set(hostId, { total, sessions, backfill });
    heads.load(hostId, withHead);
    hostsLoaded.add(hostId);
  }

  /** Lists what the store holds for the Host, once at a time, for the head index and the Host's usage. A listing that a deletion overtook is not adopted: the deletion marks the Host loaded. A session the listing wrongly shows as served is found without a head when a browser opens it, and unserved. */
  function loadHost(hostId: string): Promise<void> {
    if (hostsLoaded.has(hostId)) return Promise.resolve();
    let pending = loading.get(hostId);
    if (!pending) {
      pending = (async () => {
        const listing = await store.catalog?.list(hostPrefix(hostId)) ?? [];
        if (!hostsLoaded.has(hostId)) adopt(hostId, listing);
      })().finally(() => { loading.delete(hostId); });
      loading.set(hostId, pending);
    }
    return pending;
  }

  function account(hostId: string, sessionKey: string, bytes: number, backfillBytes: number): void {
    const host = usage.get(hostId) ?? { total: 0, sessions: new Map<string, number>(), backfill: new Map<string, number>() };
    usage.set(hostId, host);
    host.total += bytes - (host.sessions.get(sessionKey) ?? 0);
    host.sessions.set(sessionKey, bytes);
    if (backfillBytes > 0) host.backfill.set(sessionKey, backfillBytes); else host.backfill.delete(sessionKey);
  }

  /** What the history backfill holds in the Host's other sessions. */
  function otherBackfillBytes(hostId: string, sessionKey: string): number {
    let others = 0;
    for (const [key, bytes] of usage.get(hostId)?.backfill ?? []) if (key !== sessionKey) others += bytes;
    return others;
  }

  /** Whether the Host can take `size` for this session, counting what its other sessions hold. */
  function hostHasRoom(hostId: string, sessionKey: string, size: number): boolean {
    const host = usage.get(hostId);
    return !host || host.total - (host.sessions.get(sessionKey) ?? 0) + size <= limits.hostBytes;
  }

  /** Evicts bodies, from the larger window to none, until the journal is within `target` or nothing more can go. */
  function shrink(journal: SessionJournal, target: number): number {
    let size = journal.residentBytes();
    for (const keep of [5, 1, 0]) {
      if (size <= target) break;
      journal.evict(keep);
      size = journal.residentBytes();
    }
    return size;
  }

  /** The most this session may hold: its own limit, or what the Host's quota leaves after its other sessions. */
  function roomOf(hostId: string, sessionKey: string): number {
    const host = usage.get(hostId);
    const others = host ? host.total - (host.sessions.get(sessionKey) ?? 0) : 0;
    return Math.min(limits.sessionBytes, limits.hostBytes - others);
  }

  /**
   * Checks each entry that grows the journal against the limits. A window is refused only when the whole window and what a
   * replacement keeps (the meta and the live-only items, which are capped to leave room for a window) do not fit the room;
   * otherwise it is admitted whole, after bodies are evicted so that an extension fits. The growing entries evict bodies to
   * make room before they are refused; an entry larger than the room is refused before anything is evicted. The size is
   * measured once and then counted up by the entries.
   */
  function admission(hostId: string, sessionKey: string, journal: SessionJournal): (entry: JournalPublishEntry) => void {
    let size: number | undefined;
    return entry => {
      // A journal that is missing rows takes a window before anything else, the head included.
      if (entry.op !== 'window' && journal.incomplete) throw new JournalIncompleteRefused();
      if (entry.op === 'head') return;
      if (entry.op === 'window') {
        // What sync will do decides what is checked: nothing for a window the journal already holds, the growth for an
        // extension (after bodies are evicted for it), and what a replacement keeps plus the whole window for a replacement.
        size = undefined;
        const room = roomOf(hostId, sessionKey);
        const growth = journal.extensionBytes(entry.items, entry.order);
        if (growth === 0) return;
        if (growth !== undefined) {
          if (journal.residentBytes() + growth > room) shrink(journal, room - growth);
          if (journal.residentBytes() + growth <= room) return;
        }
        journal.dropOldestLiveOnly(limits.liveOnlyItems, liveOnlyBytesMax, true);
        if (journal.keptBytes() + utf8ByteLength(JSON.stringify(entry)) > room) {
          // A refused window leaves the journal behind its Controller, so its bodies stop holding room the Host needs.
          journal.evict(0);
          throw new JournalQuotaRefused(room < limits.sessionBytes ? 'host' : 'session');
        }
        return;
      }
      if (entry.op !== 'append' && entry.op !== 'prepend') return;
      const entryBytes = utf8ByteLength(JSON.stringify(entry));
      if (entry.op === 'prepend' && entry.backfill === true) {
        // The backfill has its own budgets, so history nobody opened never takes the room of live and opened sessions.
        const own = journal.backfillBytes + entryBytes;
        if (own > limits.backfillSessionBytes || otherBackfillBytes(hostId, sessionKey) + own > limits.backfillHostBytes) throw new JournalQuotaRefused('backfill');
      }
      const room = roomOf(hostId, sessionKey);
      if (entryBytes > room) throw new JournalQuotaRefused(room < limits.sessionBytes ? 'host' : 'session');
      size ??= journal.residentBytes();
      if (size + entryBytes > room) size = shrink(journal, room - entryBytes);
      if (size + entryBytes > room) throw new JournalQuotaRefused(room < limits.sessionBytes ? 'host' : 'session');
      size += entryBytes;
    };
  }

  /** Evicts the bodies that left the retained window since the last eviction; bodies filled back since stay. */
  function evictLeavers(journal: SessionJournal): void {
    const before = windows.get(journal) ?? windowOf(journal);
    const from = before.epoch === journal.epoch ? before.start : Number.NEGATIVE_INFINITY;
    const start = Math.max(from, journal.windowStart(retainTurns, retainItems));
    if (start > from) journal.evictRange(from, start, 'words');
    windows.set(journal, { epoch: journal.epoch, start });
  }

  function apply(journal: SessionJournal, publication: JournalPublication, entry: JournalPublishEntry, published: JournalPublished, roomBytes: number): void {
    switch (entry.op) {
      case 'append': { const row = journal.append(publication, entry.row); if (row) published.events.push({ kind: 'row', row, itemSeqStart: journal.seqStartOf(row.itemKey) ?? row.seq }); break; }
      case 'complete': journal.complete(publication, entry.itemKey, entry.digest); break;
      case 'alias': journal.alias(publication, entry.itemKey, entry.clientMessageId); break;
      case 'window': {
        const result = journal.sync(publication, entry.items, { roomBytes, ...(entry.order ? { order: entry.order } : {}) });
        const bytes = utf8ByteLength(JSON.stringify(entry));
        published.window = result.outcome === 'replaced' ? { outcome: 'replaced', reason: result.reason, bytes } : { outcome: result.outcome, bytes };
        if (result.outcome === 'appended') for (const row of result.rows) published.events.push({ kind: 'row', row, itemSeqStart: journal.seqStartOf(row.itemKey) ?? row.seq });
        else if (result.outcome === 'replaced') published.events.push({ kind: 'replaced', epoch: result.epoch });
        break;
      }
      case 'prepend': journal.prepend(publication, entry.items, entry.backfill === true ? utf8ByteLength(JSON.stringify(entry)) : 0); break;
      case 'rebind': {
        const at = journal.rebind(publication, entry.itemKey, entry.previous, entry.replacement);
        if (at) published.events.push({ kind: 'rebound', ...at, previous: entry.previous, replacement: entry.replacement });
        break;
      }
      case 'outcome':
        if (journal.outcome(publication, entry.background)) {
          published.events.push({ kind: 'outcome', providerId: entry.providerId, ...(entry.turnId === undefined ? {} : { turnId: entry.turnId }), background: entry.background, occurredAt: entry.occurredAt });
        }
        break;
      case 'head': {
        const before = journal.publisher?.watermark;
        journal.setHead(publication, entry.head);
        const head = journal.head;
        if (journal.publisher?.watermark !== before && head) published.events.push({ kind: 'head', head });
        break;
      }
      // An operation this service does not know is refused, never skipped: skipping it would advance the watermark and lose it.
      default: throw new JournalInvalidPublicationError(`unknown operation at sequence ${String((entry as { sequence: number }).sequence)}`);
    }
  }

  /** The refusal for an error the journal raises on purpose; undefined for an unexpected one. */
  function refusalOf(error: unknown, sequence: number): JournalRefusal | undefined {
    if (error instanceof JournalQuotaRefused) return { sequence, reason: 'quota_exceeded' };
    if (error instanceof JournalIncompleteRefused) return { sequence, reason: 'incomplete' };
    if (error instanceof JournalFencedError) return { sequence, reason: 'fenced' };
    // Entries before the gap were lost: the publisher must open the journal again, and must not skip this refusal.
    if (error instanceof JournalSequenceGapError) return { sequence, reason: 'sequence_gap' };
    if (error instanceof JournalInvalidPublicationError) return { sequence, reason: 'invalid' };
    return undefined;
  }

  return {
    open: (hostId, sessionKey, publisherId, openOptions) => serialized<JournalOpened | JournalOpenRefusal>(hostId, async () => {
      if (openOptions.allowed && !openOptions.allowed()) return { refused: 'unavailable' };
      await loadHost(hostId);
      const key = storeKey(hostId, sessionKey);
      const journal = (await load(hostId, sessionKey, true))!;
      if (openOptions.allowed && !openOptions.allowed()) {
        if (journal.publisher === null) drop(key);
        return { refused: 'unavailable' };
      }
      const { generation, watermark } = journal.claim(publisherId);
      const bytes = (await persist(hostId, sessionKey, journal)) ?? journal.residentBytes();
      needsReopen.delete(key);
      account(hostId, sessionKey, bytes, journal.backfillBytes);
      remember(hostId, sessionKey, journal, bytes);
      trimCache(key);
      return { generation, watermark };
    }),

    publish: (hostId, sessionKey, generation, entries) => serialized<JournalPublished>(hostId, async () => {
      const fenced = (): JournalPublished => ({ events: [], watermark: 0, refusal: { sequence: entries[0]?.sequence ?? 0, reason: 'fenced' } });
      const key = storeKey(hostId, sessionKey);
      if (needsReopen.has(key)) return fenced();
      const published: JournalPublished = { events: [], watermark: 0 };
      let journal!: SessionJournal;
      let bytes = 0;
      try {
        await loadHost(hostId);
        const loaded = await load(hostId, sessionKey, false);
        const publisherId = loaded?.publisher?.publisherId;
        if (!loaded || publisherId === undefined) return fenced();
        journal = loaded;
        const admit = admission(hostId, sessionKey, journal);
        let liveOnlyChanged = false;
        for (const entry of entries) {
          const current = journal.publisher;
          const fresh = current !== null && current.generation === generation && entry.sequence === current.watermark + 1;
          try {
            if (fresh) admit(entry);
            apply(journal, { publisherId, generation, sequence: entry.sequence }, entry, published, roomOf(hostId, sessionKey));
            if (fresh) {
              if (entry.op === 'complete' || entry.op === 'window' || (entry.op === 'append' && entry.row.liveOnly === true)
                || (entry.op === 'prepend' && entry.items.some(({ row: { liveOnly } }) => liveOnly === true))) liveOnlyChanged = true;
            }
          } catch (error) {
            const refusal = refusalOf(error, entry.sequence);
            if (!refusal) throw error;
            published.refusal = refusal;
            if (error instanceof JournalQuotaRefused && entry.op === 'prepend' && entry.backfill === true) {
              // The backfill's budget is full: the journal stays whole and served, and a reader's older history is not affected.
            } else if (error instanceof JournalQuotaRefused && entry.op === 'prepend') {
              // Older history leaves no hole: the journal stays complete and served, and has no more older history to take.
              published.prependRefused = true;
            } else if (error instanceof JournalQuotaRefused && (entry.op === 'append' || entry.op === 'window')) {
              // The refused live row, or the window that did not fit, leaves the journal behind its Controller: it is not served until a window rebuilds it, and every later entry is a gap or incomplete.
              journal.markIncomplete();
              if (journal.hasHead) {
                journal.clearHead();
                published.unserved = true;
              }
            }
            break;
          }
        }
        if (liveOnlyChanged) {
          const dropped = journal.dropOldestLiveOnly(limits.liveOnlyItems, liveOnlyBytesMax);
          if (dropped.length > 0) published.droppedLiveOnly = true;
        }
        evictLeavers(journal);
        bytes = (await persist(hostId, sessionKey, journal)) ?? journal.residentBytes();
      } catch (error) {
        drop(key);
        needsReopen.add(key);
        throw error;
      }
      account(hostId, sessionKey, bytes, journal.backfillBytes);
      remember(hostId, sessionKey, journal, bytes);
      if (journal.hasHead) heads.add(hostId, sessionKey); else heads.remove(hostId, sessionKey);
      trimCache(key);
      const oldestItemKey = journal.oldestItemKey;
      return { ...published, watermark: journal.publisher?.watermark ?? 0, cursor: journal.cursor, hasHead: journal.hasHead, ...(oldestItemKey === undefined ? {} : { oldestItemKey }) };
    }),

    fill: (hostId, sessionKey, items, read) => serialized<JournalFilled>(hostId, async () => {
      const filled: string[] = [], mismatched: string[] = [], unknown: string[] = [], skipped: string[] = [];
      await loadHost(hostId);
      const journal = await load(hostId, sessionKey, false);
      const fits = (journal: SessionJournal, added: number) => {
        const size = journal.residentBytes() + added;
        return size <= Math.min(limits.sessionBytes, cacheLimits.maxBytes) && size <= roomOf(hostId, sessionKey);
      };
      let trimmed = false;
      for (const { row, digest } of items) {
        if (!journal || !journal.has(row.itemKey)) { unknown.push(row.itemKey); continue; }
        if (!journal.whole(row.itemKey)) {
          const added = utf8ByteLength(JSON.stringify(row));
          if (!fits(journal, added) && !trimmed) {
            // The first body that does not fit: bodies outside the retained window, such as ones filled earlier, make room once.
            trimmed = true;
            const evicted = new Set(journal.evict(retainTurns, retainItems, 'words'));
            for (const key of filled.filter(filledKey => evicted.has(filledKey))) skipped.push(key);
            for (const key of evicted) { const at = filled.indexOf(key); if (at >= 0) filled.splice(at, 1); }
          }
          if (!fits(journal, added)) { skipped.push(row.itemKey); continue; }
        }
        const outcome = journal.fill(row.itemKey, bodyFromRow(row), digest);
        (outcome === 'filled' ? filled : outcome === 'mismatch' ? mismatched : unknown).push(row.itemKey);
      }
      if (journal) {
        const bytes = (await persist(hostId, sessionKey, journal)) ?? journal.residentBytes();
        account(hostId, sessionKey, bytes, journal.backfillBytes);
        remember(hostId, sessionKey, journal, bytes);
        trimCache(storeKey(hostId, sessionKey));
      }
      const page = read ? journal?.page(read.request, { olderBeyondJournal: read.olderBeyondJournal() }) : undefined;
      return { filled, mismatched, unknown, ...(skipped.length > 0 ? { skipped } : {}), ...(page ? { page } : {}) };
    }),

    page: (hostId, sessionKey, request, olderBeyondJournal) => serialized<JournalPageResult | undefined>(hostId, async () =>
      (await load(hostId, sessionKey, false))?.page(request, { olderBeyondJournal })),

    items: (hostId, sessionKey, itemKeys) => serialized<JournalItems | undefined>(hostId, async () => {
      const journal = await load(hostId, sessionKey, false);
      if (!journal) return undefined;
      const items: JournalItems = { entries: [], hollow: [], unknown: [] };
      for (const key of itemKeys) {
        const entry = journal.wholeEntry(key);
        if (entry) items.entries.push(entry);
        else (journal.has(key) ? items.hollow : items.unknown).push(key);
      }
      return items;
    }),

    status: (hostId, sessionKey) => serialized<JournalStatus | undefined>(hostId, async () => {
      const journal = await load(hostId, sessionKey, false);
      if (!journal) return undefined;
      const head = journal.head;
      const oldestItemKey = journal.oldestItemKey;
      return { cursor: journal.cursor, ...(head ? { head } : {}), ...(oldestItemKey === undefined ? {} : { oldestItemKey }) };
    }),

    forget: hostId => serialized<void>(hostId, async () => {
      for (const [key, entry] of cache) if (entry.hostId === hostId) drop(key);
    }),

    served: (hostId, sessionKey) => heads.served(hostId, sessionKey),

    unserve(hostId, sessionKey) {
      heads.remove(hostId, sessionKey);
    },

    unserveHead: (hostId, sessionKey, generation) => serialized<JournalPublished | undefined>(hostId, async () => {
      const key = storeKey(hostId, sessionKey);
      if (needsReopen.has(key)) return undefined;
      let journal: SessionJournal | undefined;
      let cleared = false;
      let bytes = 0;
      try {
        await loadHost(hostId);
        journal = await load(hostId, sessionKey, false);
        if (!journal || journal.publisher?.generation !== generation) return undefined;
        cleared = journal.hasHead;
        if (cleared) journal.clearHead();
        bytes = (await persist(hostId, sessionKey, journal)) ?? journal.residentBytes();
      } catch (error) {
        drop(key);
        needsReopen.add(key);
        throw error;
      }
      account(hostId, sessionKey, bytes, journal.backfillBytes);
      remember(hostId, sessionKey, journal, bytes);
      heads.remove(hostId, sessionKey);
      trimCache(key);
      return { events: [], watermark: journal.publisher?.watermark ?? 0, cursor: journal.cursor, hasHead: false, ...(cleared ? { unserved: true as const } : {}) };
    }),

    async servedSessions(hostId) {
      await loadHost(hostId);
      return heads.sessions(hostId);
    },

    async loadAllServed() {
      const byHost = new Map<string, JournalListing[]>();
      for (const entry of await store.catalog?.list('') ?? []) {
        const at = entry.sessionKey.indexOf(':');
        if (at < 1) continue;
        const hostId = entry.sessionKey.slice(0, at);
        const listing = byHost.get(hostId) ?? [];
        listing.push(entry);
        byHost.set(hostId, listing);
      }
      for (const [hostId, listing] of byHost) if (!hostsLoaded.has(hostId)) adopt(hostId, listing);
      heads.markEveryHostLoaded();
    },

    setBackfillReach(hostId, reach) {
      if (reach === null) reaches.delete(hostId); else reaches.set(hostId, reach);
    },

    backfillReach: hostId => reaches.get(hostId),

    deleteHost: hostId => serialized<void>(hostId, async () => {
      const prefix = hostPrefix(hostId);
      const known = [...(usage.get(hostId)?.sessions.keys() ?? [])];
      for (const key of [...cache.keys()]) if (key.startsWith(prefix)) drop(key);
      for (const key of [...needsReopen]) if (key.startsWith(prefix)) needsReopen.delete(key);
      if (store.catalog) await store.catalog.deletePrefix(prefix);
      else for (const sessionKey of known) await store.delete(storeKey(hostId, sessionKey));
      heads.clearHost(hostId);
      usage.set(hostId, { total: 0, sessions: new Map(), backfill: new Map() });
      reaches.delete(hostId);
      hostsLoaded.add(hostId);
    }),

    search: (hostId, query, limit) => serialized(hostId, async () => {
      const prefix = hostPrefix(hostId);
      const matches = await store.text?.search(prefix, query, limit) ?? [];
      return matches.map(match => ({ sessionKey: match.scope.slice(prefix.length), itemKey: match.key, at: match.at, snippet: match.snippet }));
    }),
  };
}
