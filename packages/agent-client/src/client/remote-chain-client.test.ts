import { describe, expect, it } from 'vitest';
import { RemoteChainClient } from './remote-chain-client.js';

const bot = 'b_' + '1'.repeat(32);
const reply = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status });

describe('the person\'s board edit through the audit route', () => {
  it('reads pending suggestions in a library view that also carries the account time zone', async () => {
    const library = { timeZone: 'Europe/Berlin', about: [], skills: [], aboutVersion: 3,
      aboutProposals: [{ op: 'add', id: 'p' + 'a'.repeat(32), at: 1, botId: bot, by: 'Map', text: 'Use miles.', tier: 'profile' }] };
    const client = new RemoteChainClient('https://relay.test/', reply({ chains: [], names: {}, paused: [], thresholds: {}, library }) as never);
    expect((await client.list()).library).toEqual(library);
  });

  it('posts the edit as an update_board action for the bot and returns what a stale edit overwrote', async () => {
    let sent: { url: string; body: unknown } | undefined;
    const client = new RemoteChainClient('https://relay.test/', (async (url: URL, init: RequestInit) => {
      sent = { url: String(url), body: JSON.parse(String(init.body)) };
      return new Response(JSON.stringify({ items: [{ key: 1, version: 3, overwrote: [{ field: 'status', was: 'waiting', by: bot }] }] }));
    }) as never);
    const result = await client.writeBoard(bot, { items: [{ key: 1, version: 1, status: 'working' }] });
    expect(sent).toEqual({ url: 'https://relay.test/v1/remote/chains/action', body: { action: 'update_board', botId: bot, items: [{ key: 1, version: 1, status: 'working' }] } });
    expect(result.items[0]!.overwrote).toEqual([{ field: 'status', was: 'waiting', by: bot }]);
  });

  it.each([400, 409])('never drops the observation or resubmits when the Relay returns %i', async status => {
    const sent: unknown[] = [];
    const client = new RemoteChainClient('https://relay.test/', async (_, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ error: 'Refused' }), { status });
    });
    const item = { key: 1, title: 'Notes', status: 'open' as const, assignee: 'self' as const, links: [], version: 1, changedAt: {}, updatedAt: 1, updatedBy: bot };
    const edit = { items: [{ key: 1, version: 1, status: 'done' as const }],
      ifItem: { teamId: 'inbox', seatId: 'main', hostId: 'mac', providerId: 'codex', nativeSessionId: 'chief', planVersion: 0, item } };
    await expect(client.writeBoard(bot, edit)).rejects.toThrow('Refused');
    expect(sent).toEqual([{ action: 'update_board', botId: bot, ...edit }]);
  });

  it('reports the Relay\'s refusal and refuses an answer that is not a write result', async () => {
    await expect(new RemoteChainClient('https://relay.test/', reply({ error: 'No item 9 on the board.' }, 409) as never).writeBoard(bot, {})).rejects.toThrow('No item 9');
    await expect(new RemoteChainClient('https://relay.test/', reply({ items: 'x' }) as never).writeBoard(bot, {})).rejects.toThrow();
  });

  it('lists the chains with the bots\' routines and the unattended work as the Relay reports them, and neither when it reports none', async () => {
    const unattended = { settings: { budget: { perDay: 5 } }, timeZone: 'UTC', day: '2026-11-30', today: { usd: 1, bots: {} }, month: { usd: 1, bots: {} }, limits: [], tripped: [], unpriced: [] };
    const routines = { [bot]: [] };
    const view = await new RemoteChainClient('https://relay.test/', reply({ chains: [], names: {}, paused: [], thresholds: {}, routines, unattended }) as never).list();
    expect(view).toMatchObject({ routines, unattended });
    const plain = await new RemoteChainClient('https://relay.test/', reply({ chains: [], names: {}, paused: [] }) as never).list();
    expect(plain).not.toHaveProperty('unattended'); expect(plain).not.toHaveProperty('routines');
  });
});
