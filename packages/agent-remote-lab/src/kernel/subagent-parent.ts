import { sessionKey } from '@orchardworks/agent-client';
import type { BotPlace } from './workbench-mode.js';
import type { BotRow, SubagentState } from './bot-roster.js';

/**
 * The bot a native subagent belongs to, for its details: the bot's place and name, and the subagent's own state when the bot lists it.
 *
 * Contract
 * - A subagent saved under a bot belongs to that bot; otherwise the bot that shows its parent session does.
 * - Nothing when no bot shows either: the conversation is an Other session, and its details have no parent to open.
 */
export interface SubagentParent { place: Extract<BotPlace, { kind: 'bot' }>; name: string; state?: SubagentState }

interface Child { hostId?: string; providerId: string; nativeSessionId: string; parentNativeSessionId: string }

export function subagentParent(rows: readonly BotRow[], child: Child): SubagentParent | undefined {
  const hostId = child.hostId ?? 'local', key = sessionKey({ hostId, providerId: child.providerId, nativeSessionId: child.nativeSessionId });
  const parentKey = sessionKey({ hostId, providerId: child.providerId, nativeSessionId: child.parentNativeSessionId });
  for (const row of rows) {
    const saved = row.subagents.find(item => sessionKey(item.session) === key);
    if (saved) return { place: { kind: 'bot', groupId: row.groupId, viewId: row.viewId }, name: row.name, state: saved.state };
  }
  const shows = rows.find(row => sessionKey(row.session) === parentKey || sessionKey(row.binding) === parentKey);
  return shows ? { place: { kind: 'bot', groupId: shows.groupId, viewId: shows.viewId }, name: shows.name } : undefined;
}
