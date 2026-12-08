import { expect, it } from 'vitest';
import { MoveClient, MoveRefused } from './move-client.js';

const status = { botId: 'b_1', current: { hostId: 'mac', providerId: 'claude' }, moves: [] };
const reply = (code: number, body: unknown) => async () => new Response(JSON.stringify(body), { status: code, headers: { 'content-type': 'application/json' } });

it('reads a bot\'s move and starts one with a computer, an agent and a folder', async () => {
  const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
  const client = new MoveClient('https://relay.example/u/x/', async (url, init) => { calls.push({ url: String(url), ...(init?.method ? { method: init.method } : {}), ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) }); return reply(200, status)(); });
  await expect(client.status('b_1')).resolves.toEqual(status);
  await client.start('b_1', { hostId: 'linux', providerId: 'codex', cwd: '/work' });
  expect(calls).toEqual([{ url: 'https://relay.example/u/x/v1/remote/bots/b_1/move' }, { url: 'https://relay.example/u/x/v1/remote/bots/b_1/move', method: 'POST', body: { hostId: 'linux', providerId: 'codex', cwd: '/work' } }]);
});

it('keeps the code of a refusal, and says unavailable for an answer of another shape', async () => {
  await expect(new MoveClient('https://relay.example', reply(409, { code: 'move_cooldown', error: 'This bot moved less than an hour ago.' })).start('b_1', { hostId: 'l', providerId: 'c', cwd: '/w' }))
    .rejects.toEqual(new MoveRefused('move_cooldown', 'This bot moved less than an hour ago.'));
  await expect(new MoveClient('https://relay.example', reply(200, { botId: 'b_1' })).status('b_1')).rejects.toThrow('The move is unavailable.');
});

it('checks the target folder the person picks, and says unavailable for an answer of another shape', async () => {
  const readiness = { ready: false, checks: [{ key: 'repository', state: 'fail', code: 'not_a_repository' }] };
  const urls: string[] = [];
  const client = new MoveClient('https://relay.example/u/x/', async url => { urls.push(String(url)); return reply(200, readiness)(); });
  await expect(client.check('b_1', { hostId: 'linux', providerId: 'codex', cwd: '/work/parser' })).resolves.toEqual(readiness);
  expect(urls).toEqual(['https://relay.example/u/x/v1/remote/bots/b_1/move/check?hostId=linux&providerId=codex&cwd=%2Fwork%2Fparser']);
  await expect(new MoveClient('https://relay.example', reply(200, { ready: 'yes' })).check('b_1', { hostId: 'l', providerId: 'c', cwd: '/w' })).rejects.toThrow('The move is unavailable.');
});
