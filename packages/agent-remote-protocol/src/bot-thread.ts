import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { BotId } from './bots.js';

/**
 * Two-party threads (`docs/superpowers/specs/2026-12-09-two-party-threads-design.md`): the messages between bots as the Relay recorded them.
 * The Relay is the source of truth: a bot's timeline holds the messages it received, framed, but never the words it sent, because a tool call's
 * arguments are not part of the timeline. So the receiver's inbox entry of each message keeps what was said (`BotSaid`), and one read answers a
 * bot's messages with every other bot, or with one, paged, newest last.
 *
 * Route (owner only, `team-routes.ts`): `GET /v1/remote/bots/<botId>/messages[?with=<botId>][&before=<cursor>][&limit=<n>]` answers a `BotThread`.
 * Each message carries its receipts (delivered, seen inside a running turn or by a new one, answered). The inbox keeps its latest 64 messages,
 * so older messages are gone from the Relay; the timeline's framed inputs still show the ones the bot received.
 */

/** What one recorded message keeps of its words: room for the 300 characters a bot may send and the attachment lines the Relay adds. */
export const BOT_SAID_LIMIT = 600;
/** The most messages one page answers, and how many it answers when the page asks for no number. */
export const BOT_THREAD_PAGE_MAX = 64;
export const BOT_THREAD_PAGE_DEFAULT = 30;

/** What a message says it is to its receiver (bots design 3.1); `ack` is an acknowledgement. Without it, it is ordinary conversation. */
export const BotMessageStatus = Type.Union([Type.Literal('progress'), Type.Literal('done'), Type.Literal('failed'), Type.Literal('needs_input'), Type.Literal('ack')]);
export type BotMessageStatus = Static<typeof BotMessageStatus>;
const MessageId = Type.String({ pattern: '^m[0-9a-f]{12}$' });
const time = Type.Number({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });

/** What the receiver's inbox entry keeps of a bot's message: its words (cut at `BOT_SAID_LIMIT`), when it was sent and what it answers. */
export const BotSaid = Type.Object({
  text: Type.String({ minLength: 1, maxLength: BOT_SAID_LIMIT }), at: time,
  replyTo: Type.Optional(MessageId), final: Type.Optional(Type.Literal(true)), status: Type.Optional(BotMessageStatus),
}, { additionalProperties: false });
export type BotSaid = Static<typeof BotSaid>;

/** One message of a thread, as the page reads it. */
export const BotThreadMessage = Type.Object({
  id: MessageId, from: BotId, to: BotId, text: Type.String({ minLength: 1, maxLength: BOT_SAID_LIMIT }), at: time,
  replyTo: Type.Optional(MessageId), final: Type.Optional(Type.Literal(true)), status: Type.Optional(BotMessageStatus),
  /** Sent urgent: it joins the receiver's running turn (steer, 0.3.47). */
  urgent: Type.Optional(Type.Literal(true)),
  /** The board item it is about. */
  item: Type.Optional(Type.Integer({ minimum: 1 })),
  /** Read receipts: the receiver's Host gave it to the session; the session took it in, inside its running turn (`steered`) or by a new turn; it was answered. */
  delivered: Type.Optional(time), seen: Type.Optional(time), steered: Type.Optional(Type.Literal(true)), answered: Type.Optional(Type.Literal(true)),
}, { additionalProperties: false });
export type BotThreadMessage = Static<typeof BotThreadMessage>;

/** Where the next older page starts: the time and id of the oldest message answered. */
export const BotThreadCursor = Type.String({ pattern: '^[0-9]{1,16}\\.m[0-9a-f]{12}$' });
export const BotThread = Type.Object({
  botId: BotId, with: Type.Optional(BotId),
  /** Oldest first, newest last. */
  messages: Type.Array(BotThreadMessage, { maxItems: BOT_THREAD_PAGE_MAX }),
  /** Present while the Relay holds older messages of this thread. */
  before: Type.Optional(BotThreadCursor),
}, { additionalProperties: false });
export type BotThread = Static<typeof BotThread>;
export const isBotThread = (value: unknown): value is BotThread => Value.Check(BotThread, value);

export const botThreadCursor = (message: Pick<BotThreadMessage, 'at' | 'id'>): string => `${Math.floor(message.at)}.${message.id}`;
/** Whether a message comes before the cursor: older, or as old with a smaller id. */
export function beforeCursor(message: Pick<BotThreadMessage, 'at' | 'id'>, cursor: string): boolean {
  const [at, id] = [Number(cursor.slice(0, cursor.indexOf('.'))), cursor.slice(cursor.indexOf('.') + 1)];
  return Math.floor(message.at) < at || (Math.floor(message.at) === at && message.id < id);
}
/** The path of the read, relative to the Relay's base URL. */
export function botThreadPath(botId: string, query: { with?: string; before?: string; limit?: number } = {}): string {
  const params = new URLSearchParams();
  if (query.with) params.set('with', query.with);
  if (query.before) params.set('before', query.before);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  const search = params.toString();
  return `v1/remote/bots/${encodeURIComponent(botId)}/messages${search ? `?${search}` : ''}`;
}
