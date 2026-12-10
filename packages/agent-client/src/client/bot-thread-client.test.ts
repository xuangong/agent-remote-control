import { expect, it } from 'vitest';
import { BOT_THREAD_VECTORS, THREAD_BOTS } from '@orchardworks/agent-remote-protocol/testing';
import { BotThreadClient } from './bot-thread-client.js';

const answer = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });

it('reads the Relay\'s answers of the shared fixture from the bot\'s own route', async () => {
  for (const vector of BOT_THREAD_VECTORS) {
    const seen: string[] = [];
    const client = new BotThreadClient('https://relay.example/base', async url => { seen.push(String(url)); return new Response(JSON.stringify(vector.thread)); });
    const { botId, ...query } = vector.query;
    expect(await client.read(botId, query)).toEqual(vector.thread);
    expect(seen[0]!.startsWith(`https://relay.example/base/v1/remote/bots/${botId}/messages`)).toBe(true);
  }
});

it('says the messages are unavailable for an answer that is not a thread, and carries the Relay\'s own refusal', async () => {
  await expect(new BotThreadClient('https://r/', answer(200, { botId: THREAD_BOTS.asker }) as typeof fetch).read(THREAD_BOTS.asker)).rejects.toMatchObject({ messageKey: 'timeline.thread.unavailable' });
  await expect(new BotThreadClient('https://r/', answer(500, 'no') as typeof fetch).read(THREAD_BOTS.asker)).rejects.toMatchObject({ messageKey: 'timeline.thread.unavailable' });
  await expect(new BotThreadClient('https://r/', answer(403, { error: 'Only the owner can do this.' }) as typeof fetch).read(THREAD_BOTS.asker)).rejects.toThrow('Only the owner can do this.');
});
