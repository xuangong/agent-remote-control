/**
 * Search over the text of every chat a person may read: `GET /v1/search?q=<words>&limit=<n>`.
 *
 * The Relay answers from the text index its journals keep (one per Host). A match names the chat by its Host, provider
 * and native session id, the message by its journal item key (the key a timeline entry carries), when the message was
 * written, and an excerpt with the ranges that match. Matches come newest first. `complete` is false when a Host's
 * journals could not be searched or the Relay keeps no journals, so a client can say the list may miss chats.
 * The fixture `fixtures/message-search.v1.json` holds valid and invalid requests and answers, and one exchange.
 */
export const MESSAGE_SEARCH_PATH = 'v1/search';
export const MESSAGE_SEARCH_QUERY_MAX_CHARS = 256;
export const MESSAGE_SEARCH_DEFAULT_LIMIT = 20;
export const MESSAGE_SEARCH_MAX_LIMIT = 50;
export const MESSAGE_SEARCH_MAX_TERMS = 8;
const SNIPPET_MAX_CHARS = 1024;
const SNIPPET_CHARS = 160;
const SNIPPET_LEAD = 40;
const ID_MAX_CHARS = 4096;

export interface MessageSearchRequest {
  query: string;
  limit: number;
}

export interface MessageSearchSnippet {
  text: string;
  /** `[start, end)` offsets in UTF-16 code units of `text`, in order and apart. */
  highlights: Array<[number, number]>;
}

export interface MessageSearchMatch {
  hostId: string;
  providerId: string;
  nativeSessionId: string;
  itemKey: string;
  /** When the message was written, in ms since the epoch. */
  at: number;
  snippet: MessageSearchSnippet;
}

export interface MessageSearchResult {
  matches: MessageSearchMatch[];
  complete: boolean;
  /** While a Host's history backfill has not reached every chat's start: the time back to which every chat is searched (ms). */
  reach?: number;
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= ID_MAX_CHARS;
const onlyKeys = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).every(key => keys.includes(key));

/** Reads the request from the query string of the route; undefined when it is not a valid search. */
export function parseMessageSearchRequest(params: URLSearchParams): MessageSearchRequest | undefined {
  let unknown = false;
  params.forEach((_value, key) => { if (key !== 'q' && key !== 'limit') unknown = true; });
  if (unknown || params.getAll('q').length !== 1 || params.getAll('limit').length > 1) return undefined;
  const query = params.get('q')!.trim();
  if (!query || query.length > MESSAGE_SEARCH_QUERY_MAX_CHARS) return undefined;
  const rawLimit = params.get('limit');
  if (rawLimit === null) return { query, limit: MESSAGE_SEARCH_DEFAULT_LIMIT };
  if (!/^\d{1,3}$/.test(rawLimit)) return undefined;
  const limit = Number(rawLimit);
  return limit >= 1 && limit <= MESSAGE_SEARCH_MAX_LIMIT ? { query, limit } : undefined;
}

/** The path and query of a search, relative to the Relay's base URL. */
export function messageSearchPath(request: MessageSearchRequest): string {
  return `${MESSAGE_SEARCH_PATH}?${new URLSearchParams({ q: request.query, limit: String(request.limit) }).toString()}`;
}

export function isMessageSearchSnippet(value: unknown): value is MessageSearchSnippet {
  if (!record(value) || !onlyKeys(value, ['text', 'highlights']) || typeof value.text !== 'string' || value.text.length > SNIPPET_MAX_CHARS || !Array.isArray(value.highlights)) return false;
  const text = value.text;
  let end = 0;
  return value.highlights.every(range => Array.isArray(range) && range.length === 2 && range.every(Number.isSafeInteger)
    && range[0] >= end && range[1] > range[0] && range[1] <= text.length && ((end = range[1]), true));
}

export function isMessageSearchMatch(value: unknown): value is MessageSearchMatch {
  return record(value) && onlyKeys(value, ['hostId', 'providerId', 'nativeSessionId', 'itemKey', 'at', 'snippet'])
    && id(value.hostId) && id(value.providerId) && id(value.nativeSessionId) && id(value.itemKey)
    && Number.isSafeInteger(value.at) && (value.at as number) >= 0 && isMessageSearchSnippet(value.snippet);
}

export function isMessageSearchResult(value: unknown): value is MessageSearchResult {
  return record(value) && onlyKeys(value, ['matches', 'complete', 'reach']) && typeof value.complete === 'boolean'
    && (value.reach === undefined || Number.isSafeInteger(value.reach) && (value.reach as number) >= 0)
    && Array.isArray(value.matches) && value.matches.length <= MESSAGE_SEARCH_MAX_LIMIT && value.matches.every(isMessageSearchMatch);
}

/**
 * The rule of a match, the same on the Relay and on a device without a connection: the query's words, lower case and
 * without repeats (at most `MESSAGE_SEARCH_MAX_TERMS`), must each appear somewhere in the message, in any order.
 */
export function messageSearchTerms(query: string): string[] {
  const terms = new Set<string>();
  for (const word of query.slice(0, MESSAGE_SEARCH_QUERY_MAX_CHARS).toLowerCase().split(/\s+/u)) {
    if (word) terms.add(word);
    if (terms.size === MESSAGE_SEARCH_MAX_TERMS) break;
  }
  return [...terms];
}

export function messageMatchesTerms(text: string, terms: readonly string[]): boolean {
  const lower = text.toLowerCase();
  return terms.length > 0 && terms.every(term => lower.includes(term));
}

/** An excerpt of `text` around the first occurrence of any term, on one line, with the terms it shows marked. */
export function messageSnippet(text: string, terms: readonly string[]): MessageSearchSnippet {
  const lowered = text.toLowerCase();
  // Lower case that changes the length (a few letters outside ASCII) would move the offsets: then nothing is marked.
  const lower = lowered.length === text.length ? lowered : undefined;
  let first = -1;
  if (lower) for (const term of terms) { const at = lower.indexOf(term); if (at >= 0 && (first < 0 || at < first)) first = at; }
  const start = first <= SNIPPET_LEAD ? 0 : first - SNIPPET_LEAD;
  const end = Math.min(text.length, start + SNIPPET_CHARS);
  const lead = start > 0 ? '…' : '';
  const snippet = lead + text.slice(start, end).replace(/\s/gu, ' ') + (end < text.length ? '…' : '');
  const ranges: Array<[number, number]> = [];
  if (lower) {
    const window = lower.slice(start, end);
    for (const term of terms) {
      for (let at = window.indexOf(term); at >= 0; at = window.indexOf(term, at + term.length)) ranges.push([lead.length + at, lead.length + at + term.length]);
    }
  }
  ranges.sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  const highlights: Array<[number, number]> = [];
  for (const range of ranges) {
    const last = highlights.at(-1);
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else highlights.push([range[0], range[1]]);
  }
  return { text: snippet, highlights };
}
