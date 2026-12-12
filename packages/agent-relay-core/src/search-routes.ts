import { parseMessageSearchRequest, type MessageSearchMatch, type MessageSearchResult } from '@orchardworks/agent-remote-protocol';

import { type Access } from './access.js';
import { BrokerError } from './broker-types.js';
import { type BrokerState } from './broker-state.js';
import { type HostJournals } from './host-journals.js';
import { json } from './http-replies.js';
import { type RouteGroup } from './request-input.js';

/**
 * Search over the text of every chat the caller may read: `GET /v1/search?q=<words>&limit=<n>`.
 *
 * Contract: the answer is `MessageSearchResult` (`agent-remote-protocol/message-search.ts`). Each Host the caller may use is
 * searched in its journal's text index, in parallel and in that Host's queue; the matches of all Hosts are merged newest
 * first and cut to the limit. The owner sees every chat of a Host; a person a Host is lent to sees only the chats they
 * started. `reach` is the latest time a Host's Controller told from which its transcript watcher covers every chat, among the Hosts searched; absent when none told one. A Host whose search fails, or a Relay without journals, makes the answer `complete: false` instead of failing it.
 *
 * Ports: access, brokerState, journals. It keeps no state.
 */
export interface SearchRoutesPorts {
  access: Access;
  brokerState: BrokerState;
  journals: HostJournals | undefined;
}

/** How a journal names a session: `<providerId>:<nativeSessionId>` (`journalSessionKey`). */
function sessionOf(sessionKey: string): { providerId: string; nativeSessionId: string } | undefined {
  const at = sessionKey.indexOf(':');
  return at > 0 && at < sessionKey.length - 1 ? { providerId: sessionKey.slice(0, at), nativeSessionId: sessionKey.slice(at + 1) } : undefined;
}

export function createSearchRoutes({ access, brokerState, journals }: SearchRoutesPorts): RouteGroup {
  /** Whether the caller may read a chat: the owner reads all of a Host they may use; anyone else only the chats they started. */
  const readable = (hostId: string, providerId: string, nativeSessionId: string, subject: string | undefined) => {
    if (access.owner(subject)) return true;
    const binding = brokerState.nativeBindings.get(JSON.stringify([hostId, providerId, nativeSessionId]));
    return !!binding && access.sessionAllowed(binding, subject);
  };
  return async (request, _context, url, subject) => {
    if (url.pathname !== '/v1/search') return undefined;
    if (request.method !== 'GET') return json(405, { error: 'Method is not allowed.' });
    const search = parseMessageSearchRequest(url.searchParams);
    if (!search) throw new BrokerError(400, 'invalid_request', 'Give the words to search for as q (at most 256 characters) and, if you like, a limit from 1 to 50.');
    if (!journals) return json(200, { matches: [], complete: false } satisfies MessageSearchResult);
    const hostIds = [...brokerState.hosts.keys()].filter(hostId => access.hostAllowed(hostId, subject));
    const answers = await Promise.allSettled(hostIds.map(async hostId => (await journals.search(hostId, search.query, search.limit)).flatMap((match): MessageSearchMatch[] => {
      const session = sessionOf(match.sessionKey);
      if (!session || !readable(hostId, session.providerId, session.nativeSessionId, subject)) return [];
      return [{ hostId, ...session, itemKey: match.itemKey, at: match.at, snippet: match.snippet }];
    })));
    const matches = answers.flatMap(answer => (answer.status === 'fulfilled' ? answer.value : []))
      .sort((left, right) => right.at - left.at || compare(left.hostId, right.hostId) || compare(left.providerId, right.providerId) || compare(left.nativeSessionId, right.nativeSessionId) || compare(left.itemKey, right.itemKey))
      .slice(0, search.limit);
    // Access is asked again after the Hosts answered, as a session read does: a Host taken back meanwhile shows nothing.
    const allowed = matches.filter(match => access.hostAllowed(match.hostId, subject));
    // Chats are searched back to the time from which a Host's transcript watcher covers them; the latest reach of the Hosts searched is what the page says.
    const reaches = hostIds.filter(hostId => access.hostAllowed(hostId, subject)).flatMap(hostId => journals.backfillReach(hostId) ?? []);
    const reach = reaches.length > 0 ? Math.max(...reaches) : undefined;
    return json(200, { matches: allowed, complete: answers.every(answer => answer.status === 'fulfilled'), ...(reach === undefined ? {} : { reach }) } satisfies MessageSearchResult);
  };
}

const compare = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
