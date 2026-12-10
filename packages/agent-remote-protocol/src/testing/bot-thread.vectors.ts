import type { BotThread } from '../bot-thread.js';
import type { TeamInbox } from '../team.js';

/**
 * The two-party thread fixture both ends read: the Relay's tests give `inboxes` to its read and expect `thread`; the page's tests parse
 * `thread` as the Relay's answer. Three bots: the asker (OrchardBot), the press officer and the designer.
 */
export const THREAD_BOTS = {
  asker: 'b_0000000000000000000000000000000a',
  press: 'b_0000000000000000000000000000000b',
  design: 'b_0000000000000000000000000000000c',
} as const;
type Recent = NonNullable<TeamInbox['recent']>[number];
export interface BotThreadVector {
  readonly name: string;
  readonly inboxes: ReadonlyArray<{ readonly botId: string; readonly recent: readonly Recent[] }>;
  readonly query: { readonly botId: string; readonly with?: string; readonly before?: string; readonly limit?: number };
  readonly thread: BotThread;
}
const { asker, press, design } = THREAD_BOTS;
const T = 1_765_000_000_000;
/** The asker asks the press officer, who acks and then answers; the asker thanks; the asker also asks the designer. The person's own note to a chief has no words kept. */
const inboxes: BotThreadVector['inboxes'] = [
  { botId: press, recent: [
    { id: 'm000000000001', from: asker, hop: 1, operationId: 'op-1', at: T, root: 'm000000000001', urgent: true, delivered: T + 1_000, seen: T + 2_000, steered: true, answered: true, item: 12,
      said: { text: 'When does the press release go out? The person is asking.', at: T } },
    { id: 'm000000000004', from: asker, hop: 3, operationId: 'op-4', at: T + 60_000, root: 'm000000000001', delivered: T + 61_000,
      said: { text: 'Thanks, I will tell the person.', at: T + 60_000, replyTo: 'm000000000003' } },
  ] },
  { botId: asker, recent: [
    { id: 'm000000000002', from: press, hop: 2, operationId: 'op-2', root: 'm000000000001', said: { text: 'Received, checking the schedule.', at: T + 5_000, replyTo: 'm000000000001', status: 'ack' } },
    { id: 'm000000000003', from: press, hop: 2, operationId: 'op-3', at: T + 30_000, root: 'm000000000001', delivered: T + 31_000, seen: T + 40_000,
      said: { text: 'Thursday 10:00. Legal signs off Wednesday evening.', at: T + 30_000, replyTo: 'm000000000001', final: true } },
    { id: 'm000000000006', from: design, hop: 1, operationId: 'op-6', at: T + 90_000, root: 'm000000000006' },
  ] },
  { botId: design, recent: [
    { id: 'm000000000005', from: asker, hop: 1, operationId: 'op-5', at: T + 70_000, root: 'm000000000005', urgent: true, said: { text: 'Is the cover image ready?', at: T + 70_000, status: 'needs_input' } },
  ] },
];
const m1 = { id: 'm000000000001', from: asker, to: press, text: 'When does the press release go out? The person is asking.', at: T, urgent: true, item: 12, delivered: T + 1_000, seen: T + 2_000, steered: true, answered: true } as const;
const m2 = { id: 'm000000000002', from: press, to: asker, text: 'Received, checking the schedule.', at: T + 5_000, replyTo: 'm000000000001', status: 'ack' } as const;
const m3 = { id: 'm000000000003', from: press, to: asker, text: 'Thursday 10:00. Legal signs off Wednesday evening.', at: T + 30_000, replyTo: 'm000000000001', final: true, delivered: T + 31_000, seen: T + 40_000 } as const;
const m4 = { id: 'm000000000004', from: asker, to: press, text: 'Thanks, I will tell the person.', at: T + 60_000, replyTo: 'm000000000003', delivered: T + 61_000 } as const;
const m5 = { id: 'm000000000005', from: asker, to: design, text: 'Is the cover image ready?', at: T + 70_000, status: 'needs_input', urgent: true } as const;

export const BOT_THREAD_VECTORS: readonly BotThreadVector[] = [
  { name: 'the thread with one bot holds both directions, oldest first, with receipts', inboxes, query: { botId: asker, with: press },
    thread: { botId: asker, with: press, messages: [m1, m2, m3, m4] } },
  { name: 'without a counterpart, every bot the bot exchanged words with; a message without kept words is left out', inboxes, query: { botId: asker },
    thread: { botId: asker, messages: [m1, m2, m3, m4, m5] } },
  { name: 'the same thread read from the other side', inboxes, query: { botId: press, with: asker },
    thread: { botId: press, with: asker, messages: [m1, m2, m3, m4] } },
  { name: 'a page is the newest messages, with a cursor to the older ones', inboxes, query: { botId: asker, with: press, limit: 2 },
    thread: { botId: asker, with: press, messages: [m3, m4], before: `${T + 30_000}.m000000000003` } },
  { name: 'the older page ends where the thread began, without a cursor', inboxes, query: { botId: asker, with: press, limit: 2, before: `${T + 30_000}.m000000000003` },
    thread: { botId: asker, with: press, messages: [m1, m2] } },
  { name: 'a bot with no messages has an empty thread', inboxes, query: { botId: design, with: press },
    thread: { botId: design, with: press, messages: [] } },
];
