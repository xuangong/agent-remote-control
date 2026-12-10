import type { BotThreadMessage } from '@orchardworks/agent-remote-protocol';

/**
 * The rows of a two-party thread (`docs/superpowers/specs/2026-12-09-two-party-threads-design.md` section 3). Pure.
 *
 * - H1. Oldest first. A run of messages from one sender shows the sender once, on its first bubble.
 * - H2. Ours (the conversation's bot) sit on the right, theirs on the left.
 * - H3. A reply quotes the message it answers when that message is not the bubble right before it; the quote is its first line.
 * - H4. A message carries its status (progress, result, failed, needs an answer, acknowledged, final answer) and its receipts: the furthest
 *   of sent, delivered, seen (inside the running turn when it was steered) and answered.
 * - H5. A search matches a message's words without regard to case; the matches are listed oldest first.
 */
export type ThreadReceipt = 'sent' | 'delivered' | 'seen' | 'seen_steered' | 'answered';
export interface ThreadRow {
  readonly message: BotThreadMessage;
  readonly side: 'mine' | 'theirs';
  readonly showSender: boolean;
  readonly quote?: string;
  readonly receipt: ThreadReceipt;
}

export function receiptOf(message: BotThreadMessage, replied: ReadonlySet<string>): ThreadReceipt {
  if (message.answered || replied.has(message.id)) return 'answered';
  if (message.seen !== undefined) return message.steered ? 'seen_steered' : 'seen';
  return message.delivered !== undefined ? 'delivered' : 'sent';
}

export function threadRows(messages: readonly BotThreadMessage[], me: string): ThreadRow[] {
  const ordered = [...messages].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
  const byId = new Map(ordered.map(message => [message.id, message]));
  const replied = new Set(ordered.flatMap(message => message.replyTo ? [message.replyTo] : []));
  return ordered.map((message, index) => {
    const previous = ordered[index - 1], answered = message.replyTo ? byId.get(message.replyTo) : undefined;
    const quote = answered && previous?.id !== answered.id ? answered.text.split('\n')[0]!.trim() : undefined;
    return { message, side: message.from === me ? 'mine' : 'theirs', showSender: previous?.from !== message.from, ...(quote ? { quote } : {}), receipt: receiptOf(message, replied) };
  });
}

export function threadMatches(rows: readonly ThreadRow[], query: string): string[] {
  const needle = query.trim().toLocaleLowerCase();
  return needle ? rows.filter(row => row.message.text.toLocaleLowerCase().includes(needle)).map(row => row.message.id) : [];
}
