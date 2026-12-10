import { describe, expect, it } from 'vitest';
import { BOT_THREAD_VECTORS, THREAD_BOTS } from '@orchardworks/agent-remote-protocol/testing';
import { threadMatches, threadRows } from './two-party-thread.js';

const { asker, press } = THREAD_BOTS;
const pair = BOT_THREAD_VECTORS.find(vector => vector.query.botId === asker && vector.query.with === press && !vector.query.limit)!.thread.messages;

describe('the rows of a two-party thread (H1–H5)', () => {
  it('H1/H2: oldest first, ours on the right, the sender shown once per run', () => {
    const rows = threadRows([...pair].reverse(), asker);
    expect(rows.map(row => [row.message.id, row.side, row.showSender])).toEqual([
      ['m000000000001', 'mine', true], ['m000000000002', 'theirs', true], ['m000000000003', 'theirs', false], ['m000000000004', 'mine', true]]);
  });
  it('H2: read from the other bot, the sides swap', () => {
    expect(threadRows(pair, press).map(row => row.side)).toEqual(['theirs', 'mine', 'mine', 'theirs']);
  });
  it('H3: a reply quotes what it answers only when that is not the bubble right before it', () => {
    const rows = threadRows(pair, asker);
    expect(rows.map(row => row.quote)).toEqual([undefined, undefined, 'When does the press release go out? The person is asking.', undefined]);
  });
  it('H4: the furthest receipt: answered, seen in the running turn, seen, delivered, sent', () => {
    const rows = threadRows(pair, asker);
    expect(rows.map(row => row.receipt)).toEqual(['answered', 'sent', 'answered', 'delivered']);
    const one = (extra: Record<string, unknown>) => threadRows([{ id: 'm000000000009', from: asker, to: press, text: 'x', at: 1, ...extra }], asker)[0]!.receipt;
    expect([one({}), one({ delivered: 2 }), one({ delivered: 2, seen: 3 }), one({ delivered: 2, seen: 3, steered: true })]).toEqual(['sent', 'delivered', 'seen', 'seen_steered']);
  });
  it('H5: a search matches words without regard to case, oldest first; an empty search matches nothing', () => {
    const rows = threadRows(pair, asker);
    expect(threadMatches(rows, 'THE')).toEqual(['m000000000001', 'm000000000002', 'm000000000004']);
    expect(threadMatches(rows, '  ')).toEqual([]);
  });
});
