import { parseTaskInputs, splitCutReply, splitSessionReferences, type BotThreadMessage, type ProjectedTimelineEntry } from '@orchardworks/agent-remote-protocol';
import type { Turn } from './turns.js';

/**
 * Exchanges between bots in a bot's conversation (`docs/superpowers/specs/2026-12-09-two-party-threads-design.md`): each run of messages with
 * another bot is one quiet marker line, and the words live in the two-party thread. Pure: it reads turns and the Relay's thread.
 *
 * - X1. The Relay's thread (`BotThread`) is the source of what was said. A bot's timeline holds the frames of the messages it received, which say
 *   where an inbound message sits; it never holds the words it sent, so an outbound message sits in the turn whose time span holds the moment it
 *   was sent. Tool-call arguments are never read.
 * - X2. Inbound messages make markers at the top of their turn, in place of the frame that brought them (`lead`); outbound messages make markers
 *   after the turn's work and before its answer (`tail`), in the order they were sent.
 * - X3. Adjacent markers for the same bot are one marker with a count; its direction is in, out or both.
 * - X4. An inbound frame whose message the Relay no longer keeps still makes a marker, from the frame's sender and words.
 * - X5. A marker waits while its last outbound message asked something (it answers nothing itself), has no reply and is not answered.
 * - X6. A marker is keyed by its first message, so a marker that grows keeps its identity.
 */
export type ExchangeDirection = 'in' | 'out' | 'both';
export interface ExchangeMarker {
  readonly key: string;
  /** The other bot's id, or `name:<name>` for a sender only its frame names. */
  readonly botId: string;
  readonly name: string;
  readonly count: number;
  readonly direction: ExchangeDirection;
  readonly messageIds: readonly string[];
  /** When the newest inbound message of the marker was sent, for its unread dot. */
  readonly newestInboundAt?: number;
  readonly waiting: boolean;
  /** One of its messages joined a running turn (0.3.47 steer). */
  readonly steered: boolean;
}
export interface TurnExchanges {
  readonly lead: readonly ExchangeMarker[];
  readonly tail: readonly ExchangeMarker[];
  /** The turn's prompt is nothing but other bots' messages: the markers stand in for it. */
  readonly promptIsExchange: boolean;
}

/** The bot tool that sends a message, under the names agents give it (`mcp__agent_remote__message`, `agent_remote.message`). */
export const isBotMessageTool = (name: string): boolean => /^(?:mcp__)?agent_remote(?:__|\.|_)message$/.test(name);

/** The messages from other bots that a prompt's frames carry, with their senders as the frames name them. */
export function inboundFrames(entry: ProjectedTimelineEntry | undefined): { messages: Array<{ messageId: string; from: string; body: string }>; only: boolean } {
  const item = entry?.item;
  if (!item || item.type !== 'user_message' || item.content?.some(part => part.type !== 'text')) return { messages: [], only: false };
  const inputs = parseTaskInputs(splitCutReply(splitSessionReferences(item.text).text).text) ?? [];
  const messages = inputs.flatMap(input => input.kind === 'assistant' ? [{ messageId: input.messageId, from: input.from, body: input.body }] : []);
  return { messages, only: inputs.length > 0 && messages.length === inputs.length };
}

interface Placed { readonly message: BotThreadMessage | { id: string; at: number; replyTo?: string; steered?: true; answered?: true; text: string }; readonly botId: string; readonly name: string; readonly direction: 'in' | 'out' }

const startOf = (turn: Turn): number | undefined => {
  const first = turn.prompt ?? turn.work[0]?.entries[0] ?? turn.answer[0] ?? turn.letters[0];
  return first ? Date.parse(first.timestamp) : undefined;
};

/** Adjacent markers for the same bot become one (X3); the later one's waiting state wins, as it is the newer. */
export function mergeAdjacent(markers: readonly ExchangeMarker[]): ExchangeMarker[] {
  const merged: ExchangeMarker[] = [];
  for (const marker of markers) {
    const last = merged.at(-1);
    if (!last || last.botId !== marker.botId) { merged.push(marker); continue; }
    const newest = [last.newestInboundAt, marker.newestInboundAt].filter((at): at is number => at !== undefined);
    merged[merged.length - 1] = { ...last, count: last.count + marker.count, direction: last.direction === marker.direction ? last.direction : 'both',
      messageIds: [...last.messageIds, ...marker.messageIds], waiting: marker.waiting, steered: last.steered || marker.steered,
      ...(newest.length ? { newestInboundAt: Math.max(...newest) } : {}) };
  }
  return merged;
}

/**
 * Where each turn's exchanges show (X1, X2, X4, X5). `botId` is the conversation's bot; `messages` its thread with every bot, from the Relay;
 * `nameOf` names a bot by id, and `idOf` finds the id of a sender a frame names.
 */
export function turnExchanges(turns: readonly Turn[], botId: string, messages: readonly BotThreadMessage[],
  names: { nameOf(botId: string): string | undefined; idOf(name: string): string | undefined }): readonly TurnExchanges[] {
  const byId = new Map(messages.map(message => [message.id, message]));
  const replied = new Set(messages.flatMap(message => message.to === botId && message.replyTo ? [message.replyTo] : []));
  const starts = turns.map(startOf);
  const outbound = messages.filter(message => message.from === botId).sort((a, b) => a.at - b.at);
  const marker = (placed: Placed): ExchangeMarker => ({ key: `exchange:${placed.message.id}`, botId: placed.botId, name: placed.name, count: 1, direction: placed.direction,
    messageIds: [placed.message.id], waiting: placed.direction === 'out' && !placed.message.replyTo && !placed.message.answered && !replied.has(placed.message.id), steered: !!placed.message.steered,
    ...(placed.direction === 'in' ? { newestInboundAt: placed.message.at } : {}) });
  return turns.map((turn, index) => {
    const frames = inboundFrames(turn.prompt);
    const lead = frames.messages.map(frame => {
      const recorded = byId.get(frame.messageId);
      const id = recorded?.from ?? names.idOf(frame.from) ?? `name:${frame.from}`;
      return marker({ message: recorded ?? { id: frame.messageId, at: starts[index] ?? 0, text: frame.body }, botId: id, name: names.nameOf(id) ?? frame.from, direction: 'in' });
    });
    const start = starts[index], next = starts.slice(index + 1).find((at): at is number => at !== undefined);
    const tail = start === undefined ? [] : outbound.filter(message => message.at >= start && (next === undefined || message.at < next))
      .map(message => marker({ message, botId: message.to, name: names.nameOf(message.to) ?? message.to, direction: 'out' }));
    return { lead: mergeAdjacent(lead), tail: mergeAdjacent(tail), promptIsExchange: frames.only };
  });
}
