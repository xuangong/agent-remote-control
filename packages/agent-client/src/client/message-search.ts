import {
  isMessageSearchResult, messageMatchesTerms, messageSearchPath, messageSearchTerms, messageSnippet,
  type MessageSearchMatch, type MessageSearchRequest, type MessageSearchResult,
} from '@orchardworks/agent-remote-protocol';

import type { StoredRecord, SessionIdentity } from '../device-store.js';
import { timelineEntryKey } from '../replica/timeline-entry-key.js';

/** Where the matches of a search came from: the Relay's index of every chat, or the chats this device keeps, while the Relay cannot be reached. */
export type MessageSearchSource = 'relay' | 'device';

export interface MessageSearchAnswer {
  matches: MessageSearchMatch[];
  source: MessageSearchSource;
  /** False when some chats may be missing: a Host the Relay could not search, or only what this device keeps. */
  complete: boolean;
  /** While a Host's history backfill has not reached every chat's start: the time back to which the Relay searched every chat whole (ms). Absent when the search is whole. */
  reach?: number;
}

/** Asks the Relay at `baseUrl` (`GET v1/search`). Throws when it cannot be reached or answers anything but a search result. */
export async function searchRelayMessages(baseUrl: string, request: MessageSearchRequest, options: { fetch?: typeof fetch; signal?: AbortSignal } = {}): Promise<MessageSearchResult> {
  const url = new URL(messageSearchPath(request), baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
  const response = await (options.fetch ?? globalThis.fetch)(url, { credentials: 'same-origin', ...(options.signal ? { signal: options.signal } : {}) });
  if (!response.ok) throw new Error(`The Relay answered the search with ${response.status}.`);
  const body: unknown = await response.json();
  if (!isMessageSearchResult(body)) throw new Error('The Relay answered the search with something else.');
  return body;
}

/**
 * The messages of the chats a device keeps that match a query, by the same rule as the Relay (`messageSearchTerms`): what
 * a device without a connection can find. Newest first, at most `limit`.
 */
export function storedMessageMatches(records: Iterable<StoredRecord>, request: MessageSearchRequest): MessageSearchMatch[] {
  const terms = messageSearchTerms(request.query);
  if (!terms.length) return [];
  const matches: MessageSearchMatch[] = [];
  for (const record of records) {
    const [hostId, providerId, nativeSessionId] = (JSON.parse(record.key) as [string, SessionIdentity])[1];
    for (const entry of record.entries) {
      if (entry.item.type !== 'user_message' && entry.item.type !== 'assistant_message') continue;
      if (!messageMatchesTerms(entry.item.text, terms)) continue;
      const at = Date.parse(entry.timestamp);
      matches.push({ hostId, providerId, nativeSessionId, itemKey: timelineEntryKey(entry), at: Number.isFinite(at) ? at : 0, snippet: messageSnippet(entry.item.text, terms) });
    }
  }
  return matches.sort((left, right) => right.at - left.at).slice(0, request.limit);
}

/**
 * One search for the palette: the Relay's answer when it can be reached; otherwise, or when the Relay says some chats
 * were not searched, the device's own matches as well, each message once.
 */
export async function searchMessages(request: MessageSearchRequest, sources: {
  relay(request: MessageSearchRequest, signal?: AbortSignal): Promise<MessageSearchResult>;
  device(request: MessageSearchRequest): Promise<MessageSearchMatch[]>;
}, signal?: AbortSignal): Promise<MessageSearchAnswer> {
  let relay: MessageSearchResult | undefined;
  try { relay = await sources.relay(request, signal); } catch { signal?.throwIfAborted(); }
  const reach = relay?.reach === undefined ? {} : { reach: relay.reach };
  if (relay?.complete) return { matches: relay.matches, source: 'relay', complete: true, ...reach };
  const device = await sources.device(request);
  signal?.throwIfAborted();
  const key = (match: MessageSearchMatch) => JSON.stringify([match.hostId, match.providerId, match.nativeSessionId, match.itemKey]);
  const seen = new Set((relay?.matches ?? []).map(key));
  const merged = [...relay?.matches ?? [], ...device.filter(match => !seen.has(key(match)))].sort((left, right) => right.at - left.at).slice(0, request.limit);
  return { matches: merged, source: relay ? 'relay' : 'device', complete: false, ...reach };
}
