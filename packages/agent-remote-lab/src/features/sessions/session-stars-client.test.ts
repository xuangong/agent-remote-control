import { afterEach, expect, it, vi } from 'vitest';
import { SessionStarsClient } from './session-stars-client.js';
afterEach(() => vi.restoreAllMocks());

const checkpoint = { hostId: 'host', controllerId: 'installation', roleId: 'role', roleRevision: 3, operationId: 'op-3', status: 'applied' };
const tree = { revision: 7, folders: [], stars: [] };
const client = (progress: unknown) => new SessionStarsClient('https://relay.example/u/owner/', async () => Response.json({ ...tree, successionProgress: progress }));

it('preserves validated progress independently from the Favorites tree revision', async () => {
  expect((await client({ version: 1, roles: [checkpoint] }).snapshot()).successionProgress).toEqual({ version: 1, roles: [checkpoint] });
  expect((await client({ version: 1, roles: [] }).snapshot()).successionProgress).toEqual({ version: 1, roles: [] });
  expect(await new SessionStarsClient('https://relay.example/', async () => Response.json(tree)).snapshot()).toEqual(tree);
});

it.each([
  null, { version: 2, roles: [] }, { version: 1, roles: 'invalid' },
  { version: 1, roles: [checkpoint, checkpoint] },
  ...[{ roleRevision: 0 }, { roleRevision: 1.5 }, { status: 'unknown' }, { hostId: '' }, { roleId: '' }, { operationId: '' }, { controllerId: '' }, { token: 'internal' }]
    .map(change => ({ version: 1, roles: [{ ...checkpoint, ...change }] })),
  { version: 1, roles: Array.from({ length: 1025 }, (_, index) => ({ ...checkpoint, roleId: `role-${index}` })) },
])('rejects invalid or excessive succession progress %#', async progress => {
  await expect(client(progress).snapshot()).rejects.toThrow('invalid');
});

const star = { hostId: 'host', providerId: 'codex', nativeSessionId: 'native', title: 'Research', starredAt: 1, favoriteId: 's', folderId: null, order: 0, available: true, online: true };
/** A 200 answer whose body stops partway, as when the network drops or the page is suspended. */
const cutOff = () => new Response(new ReadableStream({ start(stream) { stream.enqueue(new TextEncoder().encode('{"revision":1,"fol')); stream.error(new TypeError('Load failed')); } }), { headers: { 'content-type': 'application/json' } });
const proxyPage = () => new Response('<html>Gateway</html>', { headers: { 'content-type': 'text/html' } });
const answers = (...responses: Array<() => Response>) => {
  const fetcher = vi.fn(async () => responses.shift()!());
  return { fetcher, client: new SessionStarsClient('https://relay.example/u/owner/', fetcher as unknown as typeof fetch) };
};

it('reads a favorites answer again once when its body is cut off', async () => {
  const { fetcher, client } = answers(cutOff, () => Response.json({ revision: 1, folders: [], stars: [star] }));
  expect((await client.snapshot()).stars).toEqual([star]);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it.each([['cut off', cutOff], ['a proxy page', proxyPage]])('reports a favorites body that is %s twice as a load failure, not as invalid', async (_, answer) => {
  const { fetcher, client } = answers(answer, answer);
  const failure = await client.snapshot().catch(error => error);
  expect(failure).toMatchObject({ messageKey: 'client.view.favoritesUnreadable' });
  expect(failure.message).not.toContain('invalid');
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('never sends a favorites command twice when its answer is cut off', async () => {
  const { fetcher, client } = answers(cutOff, () => Response.json({ revision: 2, folders: [], stars: [] }));
  await expect(client.command({ type: 'remove-session', revision: 1, session: star })).rejects.toMatchObject({ messageKey: 'client.view.favoritesUnreadable' });
  expect(fetcher).toHaveBeenCalledOnce();
});

it('stops without another request when the caller cancels while the body is read', async () => {
  const controller = new AbortController();
  const fetcher = vi.fn(async () => new Response(new ReadableStream({ start(stream) { stream.enqueue(new TextEncoder().encode('{')); controller.abort(new Error('closed')); stream.error(new TypeError('Load failed')); } })));
  await expect(new SessionStarsClient('https://relay.example/', fetcher as unknown as typeof fetch).snapshot(controller.signal)).rejects.toThrow('closed');
  expect(fetcher).toHaveBeenCalledOnce();
});

it.each([
  ['stars[0].online', { revision: 1, folders: [], stars: [{ ...star, online: 'yes' }] }],
  ['stars[1].title', { revision: 1, folders: [], stars: [star, { ...star, nativeSessionId: 'other', title: 'a\nb' }] }],
  ['folders[0].order', { revision: 1, folders: [{ id: 'f', title: 'Work', parentId: null, order: 0.5 }], stars: [] }],
  ['revision', { revision: -1, folders: [], stars: [] }],
  ['successionProgress', { revision: 1, folders: [], stars: [], successionProgress: null }],
])('names the field %s when a parsed favorites answer breaks the contract', async (field, body) => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { client } = answers(() => Response.json(body));
  await expect(client.snapshot()).rejects.toMatchObject({ messageKey: 'client.view.favoritesInvalid', messageParams: { field } });
  expect(warn).toHaveBeenCalledWith(expect.stringContaining(field));
});

it('names the field of a star list answer that breaks the contract', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { client } = answers(() => Response.json({ stars: [{ ...star, available: undefined }] }));
  await expect(client.list()).rejects.toMatchObject({ messageKey: 'client.view.favoritesInvalid', messageParams: { field: 'stars[0].available' } });
});
