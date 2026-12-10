/**
 * Two-party threads (`docs/superpowers/specs/2026-12-09-two-party-threads-design.md`): what bots said to each other, from the Relay's records.
 *
 * Contract:
 * - `saidOf` is what a receiver's inbox entry keeps of a bot's message: its words cut at `BOT_SAID_LIMIT`, when it was sent, what it answers
 *   and its status (`ack` for an acknowledgement). The entry already holds the receipts, so the thread and `read_bot` read one record.
 * - `botThread` answers a bot's messages with every other bot, or with one, from the inboxes it is given: oldest first, at most `limit` of
 *   the newest before the cursor, and a cursor while older ones remain. A message without kept words (the person's note to a chief, one of an
 *   earlier Relay) is left out. Pure: no clock, no I/O.
 */
import { beforeCursor, botThreadCursor, BOT_SAID_LIMIT, BOT_THREAD_PAGE_DEFAULT, BOT_THREAD_PAGE_MAX, type BotMessageStatus, type BotSaid, type BotThread,
  type BotThreadMessage, type TeamInbox } from '@orchardworks/agent-remote-protocol';

type RecentEntry = NonNullable<TeamInbox['recent']>[number];

export function saidOf(call: { text: string; replyTo?: string; final?: boolean; ack?: true; status?: BotMessageStatus }, now: number): BotSaid {
  const words = call.text.trim() || '…';
  const status = call.ack ? 'ack' : call.status;
  return { text: words.length > BOT_SAID_LIMIT ? `${words.slice(0, BOT_SAID_LIMIT - 1)}…` : words, at: now,
    ...(call.replyTo ? { replyTo: call.replyTo, ...(call.final ? { final: true as const } : {}) } : {}), ...(status ? { status } : {}) };
}

function messageOf(to: string, entry: RecentEntry & { said: BotSaid }): BotThreadMessage {
  const { said } = entry;
  return { id: entry.id, from: entry.from, to, text: said.text, at: said.at, ...(said.replyTo ? { replyTo: said.replyTo } : {}), ...(said.final ? { final: true as const } : {}),
    ...(said.status ? { status: said.status } : {}), ...(entry.urgent ? { urgent: true as const } : {}), ...(entry.item !== undefined ? { item: entry.item } : {}),
    ...(entry.delivered !== undefined ? { delivered: entry.delivered } : {}), ...(entry.seen !== undefined ? { seen: entry.seen } : {}),
    ...(entry.steered ? { steered: true as const } : {}), ...(entry.answered ? { answered: true as const } : {}) };
}

export function botThread(inboxes: ReadonlyArray<{ readonly botId: string; readonly recent?: readonly RecentEntry[] }>,
  query: { botId: string; with?: string; before?: string; limit?: number }): BotThread {
  const limit = Math.max(1, Math.min(BOT_THREAD_PAGE_MAX, Math.floor(query.limit ?? BOT_THREAD_PAGE_DEFAULT)));
  const involved = (message: BotThreadMessage) => message.from === query.botId ? query.with === undefined || message.to === query.with
    : message.to === query.botId && (query.with === undefined || message.from === query.with);
  const all = inboxes.flatMap(inbox => (inbox.recent ?? []).flatMap(entry => entry.said ? [messageOf(inbox.botId, entry as RecentEntry & { said: BotSaid })] : []))
    .filter(message => message.from !== message.to && involved(message) && (query.before === undefined || beforeCursor(message, query.before)))
    .sort((a, b) => Math.floor(a.at) - Math.floor(b.at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const messages = all.slice(-limit);
  return { botId: query.botId, ...(query.with ? { with: query.with } : {}), messages, ...(all.length > messages.length ? { before: botThreadCursor(messages[0]!) } : {}) };
}
