// The palette's message search: the Relay's index of every chat, this device's chats while the Relay is out of reach, and
// opening a chat at the message found. The search code itself loads with the first search (`message-search-sources.ts`).
import { useCallback, useRef, useState } from 'react';
import type { TraceEntryRequest } from '../kernel/trace-model.js';
import type { SearchMessages } from '../shell/message-results.js';
import type { ActiveSessionSlice } from './useActiveSession.js';
import type { AttentionAndRosterSlice } from './useAttentionAndRoster.js';
import type { PanelsAndShortcutsSlice } from './usePanelsAndShortcuts.js';
import type { WindowModeActionsSlice } from './useWindowModeActions.js';
import type { WorkbenchShellSlice } from './useWorkbenchShell.js';
import type { AppInputs } from './types.js';

/** The entry a chat shows once it opens: the message a search found, in the session `session` names (`sessionKey`). */
export interface MessageReveal { session: string; request: TraceEntryRequest }

export type MessageSearchScope = Pick<AppInputs & ActiveSessionSlice & AttentionAndRosterSlice & PanelsAndShortcutsSlice & WindowModeActionsSlice & WorkbenchShellSlice,
  'baseUrl' | 'botRoster' | 'navigation' | 'searchRuns' | 'sessionEntries' | 'traceRequestCounter' | 'windowMode'>;

export function useMessageSearch(scope: MessageSearchScope) {
  const [messageReveal, setMessageReveal] = useState<MessageReveal>();
  // Results run with the page as it is when one is chosen, not as it was when the search answered.
  const latest = useRef(scope);
  latest.current = scope;
  const searchMessageText = useCallback<SearchMessages>(async (query, signal) => {
    const { searchMessageResults } = await import('./message-search-sources.js');
    return searchMessageResults(query, signal, () => latest.current, setMessageReveal);
  }, []);
  return { searchMessageText, messageReveal };
}

export type MessageSearchSlice = ReturnType<typeof useMessageSearch>;
