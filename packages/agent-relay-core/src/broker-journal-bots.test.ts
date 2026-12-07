import type { WindowGroup } from '@orchardworks/agent-remote-protocol';
import { afterEach, expect, it } from 'vitest';

import type { RemoteHostBrokerState } from './index.js';
import { HOST_ID, PUBLIC_ID, seedJournal, startRelay, until, type Wire } from './test-utils/journal-session-fixture.js';

/**
 * A bot's main session is read from its journal whatever the per-Host smart reading switch says (`bot-migration.md`, M1 to M3); any other
 * session follows the switch. Real Relay sockets with a scripted Controller; the account's groups are a stub.
 */
const started: Array<{ dispose(): Promise<void> }> = [];
afterEach(async () => { for (const relay of started.splice(0)) await relay.dispose(); });
const BOT = 'b_' + 'c'.repeat(32);
const groupOf = (nativeSessionId: string, bot: boolean): WindowGroup => ({
  window: { schemaVersion: 3, id: 'g', title: 'Team', revision: 1, selectedPrimaryViewId: 'v', selectedViewId: 'v',
    views: [{ id: 'v', placement: 'primary', binding: { hostId: HOST_ID, providerId: 'codex', nativeSessionId, title: 'Chief' } }] },
  bots: { rank: 'm', members: bot ? { v: { botId: BOT, name: 'Chief' } } : {} },
}) as unknown as WindowGroup;
const switchOff = (saved: RemoteHostBrokerState): RemoteHostBrokerState => ({ ...saved, hosts: saved.hosts.map(({ smartReading: _off, ...host }) => host) });
const REJECTED = 'Session stream rejected: 503';
async function relay(options: { bot: boolean; head?: boolean }) {
  const value = await startRelay({ state: switchOff, seed: store => seedJournal(store, { head: options.head ?? true }), broker: { assistantGroups: () => [groupOf('native-session', options.bot)] } });
  started.push(value);
  return value;
}
const switchRoute = (r: Awaited<ReturnType<typeof relay>>, enabled: boolean) => r.broker.handleRequest(new Request(`https://relay.example/v1/remote/hosts/${HOST_ID}/smart-reading`,
  { method: 'PUT', headers: { 'content-type': 'application/json', origin: 'https://relay.example' }, body: JSON.stringify({ providerId: 'codex', enabled }) }), {});

it('reads a bot\'s main session from its journal with the switch off', async () => {
  const r = await relay({ bot: true });
  const browser = await r.openBrowser();
  browser.send({ type: 'negotiate' });
  expect(await browser.take((message: Wire) => message.type === 'agent_snapshot', 'Snapshot')).toMatchObject({ payload: { id: PUBLIC_ID, status: 'idle' } });
});

it('does not read a session that is no bot\'s main session from its journal with the switch off', async () => {
  const r = await relay({ bot: false });
  await expect(r.openBrowser()).rejects.toThrow(REJECTED);
});

it('keeps a bot\'s stream open when the owner turns the switch off', async () => {
  const r = await relay({ bot: true });
  expect((await switchRoute(r, true))!.status).toBe(200);
  const browser = await r.openBrowser();
  browser.send({ type: 'negotiate' });
  await browser.take((message: Wire) => message.type === 'agent_snapshot', 'Snapshot');
  expect((await switchRoute(r, false))!.status).toBe(200);
  expect(browser.pair.native.closeCode).toBeUndefined();
});

it('asks the Controller for a bot\'s main session that has no journal head yet when its Host connects, and for no other session', async () => {
  const bot = await relay({ bot: true, head: false });
  const controller = await bot.connectController();
  await until(() => controller.attaches.find(message => JSON.parse(message.body).nativeSessionId === 'native-session'), 'the attach that asks for a head');
  const plain = await relay({ bot: false, head: false });
  const other = await plain.connectController();
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(other.attaches).toEqual([]);
  const served = await relay({ bot: true });
  const third = await served.connectController();
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(third.attaches).toEqual([]);
});
