// The palette's message search: the Relay's index of every chat, this device's chats while the Relay is out of reach, and
// opening a chat at the message found.
import type { MessageSearchMatch } from '@orchardworks/agent-remote-protocol';
import { useCallback, useRef, useState } from 'react';
import { sessionKey } from '../kernel/session-tree.js';
import type { TraceEntryRequest } from '../kernel/trace-model.js';
import type { MessageResult, SearchMessages } from '../shell/message-results.js';
import type { ActiveSessionSlice } from './useActiveSession.js';
import type { AttentionAndRosterSlice } from './useAttentionAndRoster.js';
import type { PanelsAndShortcutsSlice } from './usePanelsAndShortcuts.js';
import type { WindowModeActionsSlice } from './useWindowModeActions.js';
import type { WorkbenchShellSlice } from './useWorkbenchShell.js';
import type { AppInputs } from './types.js';

/** The entry a chat shows once it opens: the message a search found, in the session `session` names (`sessionKey`). */
export interface MessageReveal { session: string; request: TraceEntryRequest }

type MessageSearchScope = Pick<AppInputs & ActiveSessionSlice & AttentionAndRosterSlice & PanelsAndShortcutsSlice & WindowModeActionsSlice & WorkbenchShellSlice,
  'baseUrl' | 'botRoster' | 'navigation' | 'searchRuns' | 'sessionEntries' | 'traceRequestCounter' | 'windowMode'>;

export function useMessageSearch(scope: MessageSearchScope) {
  const [messageReveal, setMessageReveal] = useState<MessageReveal>();
  // Results run with the page as it is when one is chosen, not as it was when the search answered.
  const latest = useRef(scope);
  latest.current = scope;

  /** Opens the chat of a match where the palette opens that chat (its assistant in Bot mode, else its session), at the message. */
  const openMatch = (match: MessageSearchMatch) => {
    const { botRoster, navigation, searchRuns, traceRequestCounter, windowMode } = latest.current;
    const key = sessionKey(match);
    setMessageReveal({ session: key, request: { key: match.itemKey, requestId: ++traceRequestCounter.current, align: 'center', loadOlder: true } });
    const row = windowMode ? undefined : botRoster.sections.flatMap(section => section.rows).find(candidate => sessionKey(candidate.session) === key);
    if (row) { navigation.select({ kind: 'bot', groupId: row.groupId, viewId: row.viewId }); return; }
    const runs = searchRuns.current;
    const session = { hostId: match.hostId, providerId: match.providerId, nativeSessionId: match.nativeSessionId, title: titleOf(match) };
    runs.switchMode('window');
    runs.inMode('window', () => void searchRuns.current.openSessionFromSearch(session), true);
  };

  /** A chat's name: its assistant's, else its session's title, else its Provider. */
  const titleOf = (match: MessageSearchMatch) => {
    const { botRoster, sessionEntries } = latest.current;
    const key = sessionKey(match);
    const row = botRoster.sections.flatMap(section => section.rows).find(candidate => sessionKey(candidate.session) === key);
    return row?.name ?? sessionEntries.find(entry => sessionKey(entry) === key)?.title ?? match.providerId;
  };

  const baseUrl = scope.baseUrl;
  const searchMessageText = useCallback<SearchMessages>(async (query, signal) => {
    // The search code loads with the first search, so the page's first paint does not carry it.
    const { searchMessageSources } = await import('./message-search-sources.js');
    const answer = await searchMessageSources(baseUrl, query, signal);
    const results = answer.matches.map((match): MessageResult => ({
      id: `message:${JSON.stringify([match.hostId, match.providerId, match.nativeSessionId, match.itemKey])}`,
      title: titleOf(match), excerpt: match.snippet, at: match.at, run: () => openMatch(match),
    }));
    return { results, offline: answer.source === 'device' };
  }, [baseUrl]);

  return { searchMessageText, messageReveal };
}

export type MessageSearchSlice = ReturnType<typeof useMessageSearch>;
