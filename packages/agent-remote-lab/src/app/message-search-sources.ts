// A message search for the palette, loaded with the first search: the Relay's index, this device's chats while the Relay is
// out of reach, and opening a chat at the message found.
import { searchMessages, searchRelayMessages, storedMessageMatches } from '@orchardworks/agent-client';
import { deviceStore, type StoredRecord } from '@orchardworks/agent-client/device-store';
import { MESSAGE_SEARCH_DEFAULT_LIMIT, type MessageSearchMatch, type MessageSearchRequest } from '@orchardworks/agent-remote-protocol';
import { sessionKey } from '../kernel/session-tree.js';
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

/** A chat's name: its assistant's, else its session's title, else its Provider. */
function chatTitle(scope: MessageSearchScope, match: MessageSearchMatch): string {
  const key = sessionKey(match);
  return botRowOf(scope, key)?.name ?? scope.sessionEntries.find(entry => sessionKey(entry) === key)?.title ?? match.providerId;
}

/**
 * Opens the chat of a match where the palette opens that chat (its assistant in Bot mode, else its session in Window mode),
 * and asks it to show the message, loading older history until it does.
 */
function openMatch(scope: MessageSearchScope, match: MessageSearchMatch, reveal: (value: MessageReveal) => void): void {
  const { navigation, searchRuns, traceRequestCounter, windowMode } = scope;
  const key = sessionKey(match);
  reveal({ session: key, request: { key: match.itemKey, requestId: ++traceRequestCounter.current, align: 'center', loadOlder: true } });
  const row = windowMode ? undefined : botRowOf(scope, key);
  if (row) { navigation.select({ kind: 'bot', groupId: row.groupId, viewId: row.viewId }); return; }
  const session = { hostId: match.hostId, providerId: match.providerId, nativeSessionId: match.nativeSessionId, title: chatTitle(scope, match) };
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
  const results = answer.matches.map((match): MessageResult => ({
    id: `message:${JSON.stringify([match.hostId, match.providerId, match.nativeSessionId, match.itemKey])}`,
    title: chatTitle(scope(), match), excerpt: match.snippet, at: match.at, run: () => openMatch(scope(), match, reveal),
  }));
  return { results, offline: answer.source === 'device', ...(answer.reach === undefined ? {} : { reach: answer.reach }) };
}
