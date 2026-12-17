import { expect, it } from 'vitest';
import { fixture } from './test-utils/relay-harness.js';

it('tells a page that asked which lists changed, once per change, and nothing to a page that did not ask or to another account (item 128)', async () => {
  const f = await fixture({ configure: { listSignalMs: 20 } }); const alice = await f.login('alice'); const bob = await f.login('bob');
  const desk = await f.listen(alice, 'observation=activity&lists=1'), plain = await f.listen(alice, 'observation=activity'), stranger = await f.listen(bob, 'observation=activity&lists=1');
  // The Relay offers the signals only to the page that asked for them.
  await f.poll(() => desk.of('ready')[0]?.lists).toBe(1);
  await f.poll(() => plain.of('ready').length).toBe(1);
  expect(plain.of('ready')[0]).not.toHaveProperty('lists');
  expect(desk.of('lists_changed')).toEqual([]);

  // A Host joins the account: its pages are told the Hosts changed, with a version that advances.
  const pairing = await (await f.json(alice.basePath + 'v1/remote/pairings', alice.cookie, {})).json() as { key: string };
  const host = await f.host(pairing.key);
  await f.poll(() => desk.of('lists_changed').flatMap(frame => frame.lists).find((item: { list: string }) => item.list === 'hosts')?.version).toBeGreaterThan(1);
  const hosts = () => desk.of('lists_changed').flatMap(frame => frame.lists).filter((item: { list: string }) => item.list === 'hosts');
  const told = hosts().at(-1).version;

  // A rename changes the list again; a later commit that leaves the list as it was tells nothing more.
  const renamed = await f.json(alice.basePath + `v1/remote/hosts/${host.hostId}/name`, alice.cookie, { name: 'Desk Mac' }, 'PUT');
  expect(renamed.status, await renamed.clone().text()).toBe(200);
  await f.poll(() => hosts().at(-1)?.version).toBe(told + 1);
  const sent = desk.of('lists_changed').length;
  await f.login('alice');
  await new Promise(resolve => setTimeout(resolve, 60));
  expect(desk.of('lists_changed').length).toBe(sent);

  expect(plain.of('lists_changed')).toEqual([]);
  expect(stranger.of('lists_changed').flatMap(frame => frame.lists).filter((item: { list: string }) => item.list === 'hosts')).toEqual([]);
}, 5_000);
