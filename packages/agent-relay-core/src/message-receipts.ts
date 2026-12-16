/**
 * Read receipts of bots' messages (steer by default, 2026-12-10): a sender sees whether its message reached the receiver's session
 * (delivered: the Host gave it to the session, which accepted it) and whether the session took it in (seen), and whether it was
 * seen inside a running turn (steered) or by starting a turn. The receipts live on the receiver's inbox entry of the message, so
 * `list_bots` and `read_bot` read them from the same record the reply chain uses.
 */
import { createHash } from 'node:crypto';
import type { Team, TeamInbox, TeamMessage } from '@orchardworks/agent-remote-protocol';
import { spanText } from './peer-status.js';

export const RECENT_KEEP = 64;

type RecentEntry = NonNullable<TeamInbox['recent']>[number];

/** The id of the inbox message that carries the bot's message `messageId`. */
export const inboxMessageId = (inboxId: string, messageId: string): string => createHash('sha256').update(JSON.stringify(['assistant-message', inboxId, messageId])).digest('hex');

/** Records what the Host settled of an inbox message on the entry of the bot's message it carries; anything else is left alone. */
export function recordReceipt(team: Pick<Team, 'id' | 'inbox'>, message: Pick<TeamMessage, 'id' | 'status' | 'acceptance'>, now: number): void {
  const entry = team.inbox?.recent?.find(item => inboxMessageId(team.id, item.id) === message.id);
  if (!entry) return;
  if (message.status === 'rejected' || message.status === 'canceled') { delete entry.delivered; delete entry.seen; delete entry.steered; return; }
  if (message.status !== 'accepted') return;
  entry.delivered ??= now;
  if (message.acceptance === 'started' || message.acceptance === 'handled') {
    entry.seen ??= now;
    if (message.acceptance === 'handled') entry.steered = true;
  }
}

/** How many of its latest messages to a bot a sender reads with that bot's status. */
export const RECEIPTS_SHOWN = 3;

export interface MessageReceiptView { id: string; sent: string; priority: 'urgent' | 'not_urgent'; delivered?: string; seen?: string; seen_in?: 'running turn' | 'new turn'; answered?: true }

/** The receipts of the latest messages `from` sent to the bot whose inbox holds `recent`, newest last; acks are not listed. */
export function receiptsFrom(recent: readonly RecentEntry[] | undefined, from: string, now: number): MessageReceiptView[] {
  const ago = (at: number) => `${spanText(Math.max(0, now - at))} ago`;
  return (recent ?? []).filter(entry => entry.from === from && entry.at !== undefined).slice(-RECEIPTS_SHOWN).map(entry => ({
    id: entry.id, sent: ago(entry.at!), priority: entry.urgent ? 'urgent' : 'not_urgent',
    ...(entry.delivered !== undefined ? { delivered: ago(entry.delivered) } : {}),
    ...(entry.seen !== undefined ? { seen: ago(entry.seen), seen_in: entry.steered ? 'running turn' : 'new turn' } : {}), ...(entry.answered ? { answered: true as const } : {}) }));
}
