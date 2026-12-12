// A message search for the palette, loaded with the first search: the Relay's index, this device's chats while the Relay is
// out of reach, and opening a chat at the message found.
import { searchMessages, searchRelayMessages, storedMessageMatches } from '@orchardworks/agent-client';
import { deviceStore, type StoredRecord } from '@orchardworks/agent-client/device-store';
import { MESSAGE_SEARCH_DEFAULT_LIMIT, type MessageSearchMatch, type MessageSearchRequest, type MessageSearchSnippet } from '@orchardworks/agent-remote-protocol';
import { sessionKey } from '../kernel/session-tree.js';
import { SessionDirectoryClient } from '../kernel/directory-client.js';
import { storedRowsRelay } from '../kernel/workspace-access.js';
import type { MessageResult, MessageResults } from '../shell/message-results.js';
import type { MessageReveal, MessageSearchScope } from './useMessageSearch.js';

/** The chats this device keeps, searched by the Relay's rule; none when stored rows may not be shown. */
async function deviceMatches(baseUrl: string, request: MessageSearchRequest): Promise<MessageSearchMatch[]> {
  const relayUrl = storedRowsRelay(baseUrl);
  if (!relayUrl) return [];
  const records: StoredRecord[] = [];
  await deviceStore.scan(relayUrl, record => { records.push(record); });
  return storedMessageMatches(records, request);
}

const botRowOf = (scope: MessageSearchScope, key: string) => scope.botRoster.sections.flatMap(section => section.rows).find(row => sessionKey(row.session) === key);

/** A chat's name as the page knows it: its assistant's, else the title of a session the page opened. */
function knownTitle(scope: MessageSearchScope, match: MessageSearchMatch): string | undefined {
  const key = sessionKey(match);
  return botRowOf(scope, key)?.name ?? scope.sessionEntries.find(entry => sessionKey(entry) === key)?.title;
}

/** Titles of sessions the page has not opened, asked of their Hosts once per page and kept; a session whose Host does not answer in time is named by its Provider. */
const askedTitles = new Map<string, Promise<string | undefined>>();
const TITLE_WAIT_MS = 2_000;
function hostTitle(baseUrl: string, match: MessageSearchMatch): Promise<string | undefined> {
  const key = sessionKey(match);
  let title = askedTitles.get(key);
  if (!title) {
    title = new SessionDirectoryClient(baseUrl, undefined, match.hostId).nativeTitle(match.providerId, match.nativeSessionId, AbortSignal.timeout(TITLE_WAIT_MS)).catch(() => undefined);
    askedTitles.set(key, title);
    void title.then(found => { if (found === undefined) askedTitles.delete(key); });
  }
  return title;
}

/** A chat's name: its assistant's, else its session's title, else its Provider. */
function chatTitle(scope: MessageSearchScope, match: MessageSearchMatch, fromHost?: string): string {
  return knownTitle(scope, match) ?? fromHost ?? match.providerId;
}

/**
 * Opens the chat of a match where the palette opens that chat (its assistant in Bot mode, else its session in Window mode),
 * and asks it to show the message, loading older history until it does.
 */
function openMatch(scope: MessageSearchScope, match: MessageSearchMatch, reveal: (value: MessageReveal) => void, fromHost?: string): void {
  const { navigation, searchRuns, traceRequestCounter, windowMode } = scope;
  const key = sessionKey(match);
  reveal({ session: key, request: { key: match.itemKey, requestId: ++traceRequestCounter.current, align: 'center', loadOlder: true } });
  const row = windowMode ? undefined : botRowOf(scope, key);
  if (row) { navigation.select({ kind: 'bot', groupId: row.groupId, viewId: row.viewId }); return; }
  const session = { hostId: match.hostId, providerId: match.providerId, nativeSessionId: match.nativeSessionId, title: chatTitle(scope, match, fromHost) };
  searchRuns.current.switchMode('window');
  searchRuns.current.inMode('window', () => void searchRuns.current.openSessionFromSearch(session), true);
}

/** One search of every chat's text, as the palette's message results. */
export async function searchMessageResults(query: string, signal: AbortSignal, scope: () => MessageSearchScope, reveal: (value: MessageReveal) => void): Promise<MessageResults> {
  const baseUrl = scope().baseUrl;
  const answer = await searchMessages({ query, limit: MESSAGE_SEARCH_DEFAULT_LIMIT }, {
    relay: (request, abort) => searchRelayMessages(baseUrl, request, abort ? { signal: abort } : {}),
    device: request => deviceMatches(baseUrl, request),
  }, signal);
  const titles = await Promise.all(answer.matches.map(match => knownTitle(scope(), match) === undefined ? hostTitle(baseUrl, match) : undefined));
  signal.throwIfAborted();
  const results = answer.matches.map((match, at): MessageResult => ({
    id: `message:${JSON.stringify([match.hostId, match.providerId, match.nativeSessionId, match.itemKey])}`,
    title: chatTitle(scope(), match, titles[at]), excerpt: excerptParts(match.snippet), at: match.at, run: () => openMatch(scope(), match, reveal, titles[at]),
  }));
  return { results, offline: answer.source === 'device', reach: answer.reach };
}

/** An excerpt as plain and marked parts, in order, for rendering the marked ones as `<mark>`. */
export function excerptParts(excerpt: MessageSearchSnippet): Array<{ text: string; marked: boolean }> {
  const parts: Array<{ text: string; marked: boolean }> = [];
  let at = 0;
  for (const [start, end] of excerpt.highlights) {
    if (start > at) parts.push({ text: excerpt.text.slice(at, start), marked: false });
    parts.push({ text: excerpt.text.slice(start, end), marked: true });
    at = end;
  }
  if (at < excerpt.text.length) parts.push({ text: excerpt.text.slice(at), marked: false });
  return parts;
}
