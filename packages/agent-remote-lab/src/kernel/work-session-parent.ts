import { sessionKey } from '@orchardworks/agent-client';
import type { BotPlace } from './workbench-mode.js';
import type { BotRow, SubagentState } from './bot-roster.js';

/**
 * The bot a sub-session works for, for its details: the bot's place and name, and the sub-session's own state when the bot lists it.
 *
 * Contract
 * - A sub-session saved under a bot belongs to that bot; otherwise `owner`, the session the Relay says it works for, is looked up
 *   among the bots.
 * - Nothing when no bot shows either: the details then have no parent to open.
 */
export interface WorkSessionParent { place: Extract<BotPlace, { kind: 'bot' }>; name: string; state?: SubagentState }

interface Ref { hostId?: string; providerId: string; nativeSessionId: string }

export function workSessionParent(rows: readonly BotRow[], session: Ref, owner?: Ref): WorkSessionParent | undefined {
  const key = sessionKey({ ...session, hostId: session.hostId ?? 'local' });
  for (const row of rows) {
    const saved = row.workSessions.find(item => sessionKey(item.session) === key);
    if (saved) return { place: { kind: 'bot', groupId: row.groupId, viewId: row.viewId }, name: row.name, state: saved.state };
  }
  if (!owner) return undefined;
  const ownerKey = sessionKey({ ...owner, hostId: owner.hostId ?? 'local' });
  const shows = rows.find(row => sessionKey(row.session) === ownerKey || sessionKey(row.binding) === ownerKey);
  return shows ? { place: { kind: 'bot', groupId: shows.groupId, viewId: shows.viewId }, name: shows.name } : undefined;
}
