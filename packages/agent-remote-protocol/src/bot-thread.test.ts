import { describe, expect, it } from 'vitest';
import { Value } from '@sinclair/typebox/value';
import { beforeCursor, botThreadCursor, botThreadPath, BOT_SAID_LIMIT, isBotThread } from './bot-thread.js';
import { TeamInbox } from './team.js';
import { BOT_THREAD_VECTORS, THREAD_BOTS } from './testing.js';

describe('two-party thread schema', () => {
  it.each(BOT_THREAD_VECTORS.map(vector => [vector.name, vector] as const))('the fixture "%s" is a valid answer and its inboxes are valid records', (_name, vector) => {
    expect(isBotThread(vector.thread)).toBe(true);
    for (const inbox of vector.inboxes) expect(Value.Check(TeamInbox, { botId: inbox.botId, recent: inbox.recent })).toBe(true);
  });
  it('refuses words longer than a record keeps, an unknown status and an extra field', () => {
    const message = { id: 'm000000000001', from: THREAD_BOTS.asker, to: THREAD_BOTS.press, text: 'hi', at: 1 };
    expect(isBotThread({ botId: THREAD_BOTS.asker, messages: [message] })).toBe(true);
    expect(isBotThread({ botId: THREAD_BOTS.asker, messages: [{ ...message, text: 'x'.repeat(BOT_SAID_LIMIT + 1) }] })).toBe(false);
    expect(isBotThread({ botId: THREAD_BOTS.asker, messages: [{ ...message, status: 'chatty' }] })).toBe(false);
    expect(isBotThread({ botId: THREAD_BOTS.asker, messages: [{ ...message, receipt: 'seen' }] })).toBe(false);
  });
  it('orders by the cursor: older first, then the smaller id at the same time', () => {
    const cursor = botThreadCursor({ at: 2000.7, id: 'm000000000005' });
    expect(cursor).toBe('2000.m000000000005');
    expect(beforeCursor({ at: 1999, id: 'm00000000000f' }, cursor)).toBe(true);
    expect(beforeCursor({ at: 2000, id: 'm000000000004' }, cursor)).toBe(true);
    expect(beforeCursor({ at: 2000, id: 'm000000000005' }, cursor)).toBe(false);
    expect(beforeCursor({ at: 2001, id: 'm000000000001' }, cursor)).toBe(false);
  });
  it('builds the read\'s path with only the parts asked', () => {
    expect(botThreadPath(THREAD_BOTS.asker)).toBe(`v1/remote/bots/${THREAD_BOTS.asker}/messages`);
    expect(botThreadPath(THREAD_BOTS.asker, { with: THREAD_BOTS.press, before: '5.m000000000001', limit: 10 }))
      .toBe(`v1/remote/bots/${THREAD_BOTS.asker}/messages?with=${THREAD_BOTS.press}&before=5.m000000000001&limit=10`);
  });
});
