import { describe, expect, it } from 'vitest';
import { assistantMessageText, standingInstructionsText, type BotThreadMessage } from '@orchardworks/agent-remote-protocol';
import { BOT_THREAD_VECTORS, THREAD_BOTS } from '@orchardworks/agent-remote-protocol/testing';
import { TimelineRows } from '../testing/timeline-kinds.js';
import { foldTurns } from './turns.js';
import { inboundFrames, isBotMessageTool, mergeAdjacent, turnExchanges, type ExchangeMarker } from './exchanges.js';

const { asker, press, design } = THREAD_BOTS;
const start = Date.parse('2026-11-20T10:57:00.000Z');
const names = { nameOf: (id: string) => ({ [asker]: 'OrchardBot', [press]: 'Press Officer', [design]: 'Designer' } as Record<string, string>)[id],
  idOf: (name: string) => ({ OrchardBot: asker, 'Press Officer': press, Designer: design } as Record<string, string>)[name] };
const message = (id: string, from: string, to: string, at: number, extra: Partial<BotThreadMessage> = {}): BotThreadMessage => ({ id, from, to, text: `${id} words`, at, ...extra });
const frame = (from: string, messageId: string, extra: { replyTo?: string } = {}) => assistantMessageText({ messageId, from, body: `body of ${messageId}`, ...extra });
/** The shape of a marker in short: bot, direction and count, and whether it waits. */
const shape = (markers: readonly ExchangeMarker[]) => markers.map(marker => `${names.nameOf(marker.botId) ?? marker.botId}:${marker.direction}:${marker.count}${marker.waiting ? ':waiting' : ''}`);

/** The person asks, the bot asks the press officer and answers the person; then the officer's reply starts a turn and the bot forwards it. */
function conversation() {
  const rows = new TimelineRows('claude', start);
  rows.user('When does the release go out?', { key: 'u1', at: start + 1_000 });
  rows.tool('mcp__agent_remote__message', { type: 'other', description: 'mcp__agent_remote__message' }, 'completed', { key: 'send1' });
  rows.assistant('I asked the press officer; I will forward the answer.', { key: 'a1' });
  rows.user(frame('Press Officer', 'm000000000003', { replyTo: 'm000000000001' }), { key: 'u2', at: start + 60_000 });
  rows.assistant('Thursday 10:00.', { key: 'a2', at: start + 61_000 });
  return foldTurns(rows.entries, null, 'idle');
}

describe('exchange markers (X1–X6)', () => {
  it('X1/X2: an inbound message leads its turn and an outbound one sits in the turn whose time holds it', () => {
    const turns = conversation();
    const exchanges = turnExchanges(turns, asker, [message('m000000000001', asker, press, start + 2_500), message('m000000000003', press, asker, start + 59_000, { replyTo: 'm000000000001' })], names);
    expect(exchanges.map(turn => ({ lead: shape(turn.lead), tail: shape(turn.tail), only: turn.promptIsExchange }))).toEqual([
      { lead: [], tail: ['Press Officer:out:1'], only: false },
      { lead: ['Press Officer:in:1'], tail: [], only: true }]);
  });
  it('X5: an outbound message waits until a reply names it or it is answered', () => {
    const turns = conversation();
    const waiting = turnExchanges(turns, asker, [message('m000000000001', asker, press, start + 2_500)], names);
    expect(shape(waiting[0]!.tail)).toEqual(['Press Officer:out:1:waiting']);
    const answered = turnExchanges(turns, asker, [message('m000000000001', asker, press, start + 2_500, { answered: true })], names);
    expect(shape(answered[0]!.tail)).toEqual(['Press Officer:out:1']);
  });
  it('X4: a frame whose message the Relay no longer keeps still makes a marker from the frame', () => {
    const exchanges = turnExchanges(conversation(), asker, [], names);
    expect(shape(exchanges[1]!.lead)).toEqual(['Press Officer:in:1']);
    expect(exchanges[1]!.lead[0]!.messageIds).toEqual(['m000000000003']);
  });
  it('X4: a sender the page does not know keeps the frame\'s name', () => {
    const rows = new TimelineRows('claude', start);
    rows.user(frame('Ghost', 'm00000000000a'), { key: 'u1' });
    const [turn] = turnExchanges(foldTurns(rows.entries, null, 'idle'), asker, [], names);
    expect(turn!.lead.map(marker => [marker.botId, marker.name])).toEqual([['name:Ghost', 'Ghost']]);
  });
  it('X3: adjacent messages with one bot are one marker, in, out or both; another bot starts a new marker', () => {
    const base = { name: 'x', count: 1, waiting: false, steered: false };
    const markers = mergeAdjacent([
      { ...base, key: 'k1', botId: press, direction: 'out', messageIds: ['1'] },
      { ...base, key: 'k2', botId: press, direction: 'in', messageIds: ['2'], newestInboundAt: 5 },
      { ...base, key: 'k3', botId: press, direction: 'in', messageIds: ['3'], newestInboundAt: 9, steered: true },
      { ...base, key: 'k4', botId: design, direction: 'out', messageIds: ['4'], waiting: true }]);
    expect(markers.map(marker => [marker.key, marker.botId, marker.direction, marker.count, marker.messageIds.join(','), marker.newestInboundAt, marker.steered])).toEqual([
      ['k1', press, 'both', 3, '1,2,3', 9, true], ['k4', design, 'out', 1, '4', undefined, false]]);
  });
  it('X2: outbound messages to several bots in one turn keep the order they were sent; one before the loaded history is not shown', () => {
    const turns = conversation();
    const exchanges = turnExchanges(turns, asker, [message('m000000000009', asker, design, start - 50_000), message('m000000000001', asker, press, start + 2_500),
      message('m000000000005', asker, design, start + 3_000), message('m000000000006', asker, design, start + 3_500)], names);
    expect(shape(exchanges[0]!.tail)).toEqual(['Press Officer:out:1:waiting', 'Designer:out:2:waiting']);
  });
  it('a prompt that also carries standing instructions is not only an exchange', () => {
    const rows = new TimelineRows('claude', start);
    rows.user(`${standingInstructionsText('Be brief.')}\n\n${frame('Press Officer', 'm000000000003')}`, { key: 'u1' });
    const frames = inboundFrames(rows.entries[0]);
    expect(frames.messages.map(item => item.messageId)).toEqual(['m000000000003']);
    expect(frames.only).toBe(false);
  });
  it('the thread fixture the Relay answers places as the same markers', () => {
    const thread = BOT_THREAD_VECTORS.find(vector => vector.query.botId === asker && !vector.query.with)!.thread;
    const rows = new TimelineRows('claude', thread.messages[0]!.at - 1_000);
    rows.user('Ask them.', { key: 'u1', at: thread.messages[0]!.at - 1_000 });
    const [turn] = turnExchanges(foldTurns(rows.entries, null, 'idle'), asker, thread.messages, names);
    expect(shape(turn!.tail)).toEqual(['Press Officer:out:2', 'Designer:out:1:waiting']);
  });
  it('names the bot message tool as agents call it, and no other tool', () => {
    expect(['mcp__agent_remote__message', 'agent_remote.message', 'agent_remote_message'].every(isBotMessageTool)).toBe(true);
    expect(['mcp__agent_remote__message_task', 'message', 'mcp__other__message', 'mcp__agent_remote_sub__communicate_update'].some(isBotMessageTool)).toBe(false);
  });
  it('places a thousand messages in one pass with unique keys', () => {
    const rows = new TimelineRows('claude', start);
    rows.user('Go.', { key: 'u1', at: start });
    const many = Array.from({ length: 1000 }, (_, index) => message(`m${index.toString(16).padStart(12, '0')}`, asker, index % 2 ? press : design, start + 10 + index));
    const [turn] = turnExchanges(foldTurns(rows.entries, null, 'idle'), asker, many, names);
    expect(turn!.tail).toHaveLength(1000);
    expect(new Set(turn!.tail.map(marker => marker.key)).size).toBe(1000);
  });
});
