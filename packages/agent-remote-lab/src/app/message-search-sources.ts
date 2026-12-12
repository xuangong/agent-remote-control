// The sources of a message search, loaded with the first search: the Relay's index, and this device's chats while the Relay is out of reach.
import { searchMessages, searchRelayMessages, storedMessageMatches, type MessageSearchAnswer } from '@orchardworks/agent-client';
import { deviceStore, type StoredRecord } from '@orchardworks/agent-client/device-store';
import { MESSAGE_SEARCH_DEFAULT_LIMIT, type MessageSearchMatch, type MessageSearchRequest } from '@orchardworks/agent-remote-protocol';
import { storedRowsRelay } from '../kernel/workspace-access.js';

/** The chats this device keeps, searched by the Relay's rule; none when stored rows may not be shown. */
async function deviceMatches(baseUrl: string, request: MessageSearchRequest): Promise<MessageSearchMatch[]> {
  const relayUrl = storedRowsRelay(baseUrl);
  if (!relayUrl) return [];
  const records: StoredRecord[] = [];
  await deviceStore.scan(relayUrl, record => { records.push(record); });
  return storedMessageMatches(records, request);
}

/** One search of every chat's text for the palette (`searchMessages`). */
export function searchMessageSources(baseUrl: string, query: string, signal: AbortSignal): Promise<MessageSearchAnswer> {
  return searchMessages({ query, limit: MESSAGE_SEARCH_DEFAULT_LIMIT }, {
    relay: (request, abort) => searchRelayMessages(baseUrl, request, abort ? { signal: abort } : {}),
    device: request => deviceMatches(baseUrl, request),
  }, signal);
}
