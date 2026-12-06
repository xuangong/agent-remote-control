import { expect, it } from 'vitest';
import { PresenceClient } from './presence-client.js';

const record = { botId: 'b_1', current: { state: 'dormant', since: 5 }, actions: ['prepare'], history: [{ at: 5, to: 'dormant' }] };
const answer = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });

it('reads the record of a bot and sends an action to its own route', async () => {
  const seen: Array<{ url: string; init?: RequestInit }> = [];
  const client = new PresenceClient('https://relay.example/base', async (url, init) => { seen.push({ url: String(url), ...(init ? { init } : {}) }); return new Response(JSON.stringify(record)); });
  expect(await client.read('b_1')).toEqual(record);
  expect(await client.act('b_1', 'prepare')).toEqual(record);
  expect(seen[0]!.url).toBe('https://relay.example/base/v1/remote/bots/b_1/presence');
  expect(seen[1]!.url).toBe('https://relay.example/base/v1/remote/bots/b_1/presence/actions');
  expect([seen[1]!.init?.method, seen[1]!.init?.body]).toEqual(['POST', '{"action":"prepare"}']);
});

it('says the log is unavailable for an answer that is not a record, and carries the Relay\'s own refusal', async () => {
  await expect(new PresenceClient('https://r/', answer(200, { botId: 'b' }) as typeof fetch).read('b')).rejects.toMatchObject({ messageKey: 'presence.log.unavailable' });
  await expect(new PresenceClient('https://r/', answer(500, 'no') as typeof fetch).read('b')).rejects.toMatchObject({ messageKey: 'presence.log.unavailable' });
  await expect(new PresenceClient('https://r/', answer(403, { error: 'Only the owner can do this.' }) as typeof fetch).act('b', 'retry')).rejects.toThrow('Only the owner can do this.');
});
