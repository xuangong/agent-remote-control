import { expect, it } from 'vitest';
import { fixture, origin } from './test-utils/relay-harness.js';

it('tells every page of the account when a group of its catalog changes or is deleted, and nothing to a page that did not ask or to another account', async () => {
  const f = await fixture(); const alice = await f.login('alice'); const phone = await f.login('alice'); const bob = await f.login('bob');
  const listen = async (account: typeof alice, query = 'observation=activity&groups=1') => {
    const messages: any[] = [];
    const socket = await f.upgrade(account.basePath + `v1/session-channel?${query}`, { cookie: account.cookie, origin });
    socket.addEventListener('message', event => messages.push(JSON.parse(String(event.data))));
    return { socket, messages, groups: () => messages.filter(message => message.type === 'window_groups') };
  };
  const desk = await listen(alice), other = await listen(phone), stranger = await listen(bob), plain = await listen(alice, 'observation=activity');
  await f.poll(() => desk.groups()[0]).toEqual({ protocolVersion: '1.8.0', type: 'window_groups', snapshot: true, groups: [] });

  const window = { schemaVersion: 3, id: 'archive', title: 'Archive', revision: 0, selectedPrimaryViewId: null, selectedViewId: null, views: [] };
  const created = await f.json(alice.basePath + 'v1/windows', alice.cookie, { operationId: 'create-archive', issuedAt: Date.now(), window, bots: { rank: 'm', members: {} } });
  expect(created.status, await created.clone().text()).toBe(200);
  const revision = (await created.json() as { window: { revision: number } }).window.revision;
  await f.poll(() => other.groups().at(-1)).toEqual({ protocolVersion: '1.8.0', type: 'window_groups', groups: [{ id: 'archive', revision }] });

  // A change to the group advances its revision on every page; a commit that leaves the catalog alone sends nothing.
  const renamed = await f.json(alice.basePath + 'v1/windows/archive/operations', alice.cookie, { operationId: 'rename-archive', issuedAt: Date.now(), baseRevision: revision, operation: { type: 'rename', title: 'Old work' } });
  expect(renamed.status, await renamed.clone().text()).toBe(200);
  await f.poll(() => desk.groups().at(-1)?.groups).toEqual([{ id: 'archive', revision: revision + 1 }]);
  const sent = desk.groups().length;
  await f.login('alice');
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(desk.groups()).toHaveLength(sent);

  // A deleted group leaves the catalog of every page.
  const deleted = await f.request(alice.basePath + 'v1/windows/archive', { method: 'DELETE', headers: { cookie: alice.cookie, origin, 'content-type': 'application/json' },
    body: JSON.stringify({ operationId: 'delete-archive', issuedAt: Date.now(), baseRevision: revision + 1, operation: { type: 'delete' } }) });
  expect(deleted.status, await deleted.clone().text()).toBe(200);
  await f.poll(() => other.groups().at(-1)).toEqual({ protocolVersion: '1.8.0', type: 'window_groups', groups: [], removed: ['archive'] });

  expect(stranger.groups()).toEqual([{ protocolVersion: '1.8.0', type: 'window_groups', snapshot: true, groups: [] }]);
  expect(plain.messages.some(message => message.type === 'window_groups')).toBe(false);
});
