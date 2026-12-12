import { readFileSync } from 'node:fs';

import { MemoryJournalStore } from '@orchardworks/agent-remote-journal';
import { isMessageSearchResult, type JournalPublishEntry } from '@orchardworks/agent-remote-protocol';
import { describe, expect, it } from 'vitest';

import type { Access } from './access.js';
import type { BrokerState } from './broker-state.js';
import type { Binding } from './broker-types.js';
import { createHostJournals, type HostJournals } from './host-journals.js';
import { createSearchRoutes } from './search-routes.js';

const fixture = JSON.parse(readFileSync(new URL('../../agent-remote-protocol/src/fixtures/message-search.v1.json', import.meta.url), 'utf8'));

interface FixtureRow { itemKey: string; occurredAt: number; type: 'user_message' | 'assistant_message'; text: string }

async function publish(journals: HostJournals, hostId: string, providerId: string, nativeSessionId: string, rows: FixtureRow[]) {
  const sessionKey = `${providerId}:${nativeSessionId}`;
  const opened = await journals.open(hostId, sessionKey, 'controller-1', {});
  if (!('generation' in opened)) throw new Error('the journal did not open');
  const entries: JournalPublishEntry[] = rows.map((row, index) => ({ sequence: index + 1, op: 'append', row: {
    itemKey: row.itemKey, providerId, sourceKey: row.itemKey, occurredAt: row.occurredAt, turnId: `turn-${index}`,
    item: row.type === 'user_message' ? { type: row.type, text: row.text } : { type: row.type, text: row.text, messageId: row.itemKey },
  } }));
  await journals.publish(hostId, sessionKey, opened.generation, entries);
}

/** The route over a real journal service, with the Hosts and chats of the fixture's exchange; `alice` owns the Relay and `bob` borrows `host-1`. */
async function relay(options: { journals?: HostJournals | null; bindings?: Binding[]; secondHost?: false } = {}) {
  const journals = options.journals === null ? undefined : options.journals ?? createHostJournals({ store: new MemoryJournalStore() });
  if (journals && options.journals === undefined) {
    for (const session of fixture.exchange.sessions) await publish(journals, fixture.exchange.hostId, session.providerId, session.nativeSessionId, session.rows);
    if (options.secondHost !== false) await publish(journals, 'host-2', 'codex', 'other', [{ itemKey: 'x1', occurredAt: 1_725_000_000_000, type: 'user_message', text: 'Shannon elsewhere' }]);
  }
  const hosts = new Map([['host-1', {}], ['host-2', {}]]);
  const nativeBindings = new Map((options.bindings ?? []).map(binding => [JSON.stringify([binding.hostId, binding.providerId, binding.nativeSessionId]), binding]));
  const lent = new Set(['host-1']);
  const access = {
    owner: (subject?: string) => subject === 'alice',
    hostAllowed: (hostId: string, subject?: string) => hosts.has(hostId) && (subject === 'alice' || (subject === 'bob' && lent.has(hostId))),
    sessionAllowed: (binding: Binding, subject?: string) => binding.creatorSubject === subject,
  } as unknown as Access;
  const route = createSearchRoutes({ access, brokerState: { hosts, nativeBindings } as unknown as BrokerState, journals });
  const get = async (query: string, subject = 'alice', method = 'GET') => {
    const url = new URL(`https://relay.test/v1/search?${query}`);
    const response = await route(new Request(url, { method }), {} as never, url, subject);
    return { status: response!.status, body: await response!.json() as unknown };
  };
  return { get, route, lent, journals };
}

describe('GET /v1/search', () => {
  it('answers the exchange of the contract fixture', async () => {
    const { get } = await relay({ secondHost: false });
    expect(await get(fixture.exchange.query)).toEqual({ status: 200, body: fixture.exchange.response });
  });

  it('merges the matches of every Host the owner may use, newest first, and cuts them to the limit', async () => {
    const { get } = await relay();
    const answer = await get('q=shannon&limit=50');
    expect(isMessageSearchResult(answer.body)).toBe(true);
    expect((answer.body as { matches: Array<{ hostId: string; itemKey: string }> }).matches.map(match => `${match.hostId}/${match.itemKey}`))
      .toEqual(['host-1/b1', 'host-1/m1', 'host-2/x1']);
    expect(((await get('q=shannon&limit=1')).body as { matches: unknown[] }).matches).toHaveLength(1);
  });

  it('shows a person a Host is lent to only the chats they started, and nothing of a Host not lent to them', async () => {
    const binding = { hostId: 'host-1', providerId: 'codex', nativeSessionId: 'thread-1', agentId: 'agent-1', generation: 1, creatorSubject: 'bob' } as Binding;
    const { get } = await relay({ bindings: [binding] });
    expect(((await get('q=shannon', 'bob')).body as { matches: Array<{ itemKey: string }> }).matches.map(match => match.itemKey)).toEqual(['m1']);
    expect(((await get('q=shannon', 'carol')).body as { matches: unknown[] }).matches).toEqual([]);
  });

  it('refuses every invalid request of the fixture with 400, and another method with 405', async () => {
    const { get } = await relay();
    for (const query of fixture.request.invalid) await expect(get(query), query).rejects.toMatchObject({ status: 400, code: 'invalid_request' });
    expect((await get('q=a', 'alice', 'POST')).status).toBe(405);
  });

  it('says the answer may miss chats when a Host cannot be searched or the Relay keeps no journals', async () => {
    const inner = createHostJournals({ store: new MemoryJournalStore() });
    await publish(inner, 'host-1', 'codex', 'thread-1', [{ itemKey: 'm1', occurredAt: 5, type: 'user_message', text: 'Shannon' }]);
    const failing = { ...inner, search: async (hostId: string, query: string, limit: number) => {
      if (hostId === 'host-2') throw new Error('the partition is unreachable');
      return inner.search(hostId, query, limit);
    } } as HostJournals;
    const partial = await relay({ journals: failing });
    expect((await partial.get('q=shannon')).body).toMatchObject({ complete: false, matches: [{ itemKey: 'm1' }] });
    expect((await (await relay({ journals: null })).get('q=shannon')).body).toEqual({ matches: [], complete: false });
  });

  it('says from when a Host\'s transcript watcher covers every chat: the latest reach of the Hosts searched, nothing once it is cleared or when none told one', async () => {
    const { get, journals, lent } = await relay();
    expect((await get('q=shannon')).body).not.toHaveProperty('reach');
    journals!.setBackfillReach('host-1', 1_720_000_000_000);
    journals!.setBackfillReach('host-2', 1_722_000_000_000);
    const reached = await get('q=shannon');
    expect(isMessageSearchResult(reached.body)).toBe(true);
    expect(reached.body).toMatchObject({ reach: 1_722_000_000_000 });
    // A person a Host is lent to is told only about the Hosts they may use.
    expect((await get('q=shannon', 'bob')).body).toMatchObject({ reach: 1_720_000_000_000 });
    expect(lent.has('host-2')).toBe(false);
    journals!.setBackfillReach('host-2', null);
    expect((await get('q=shannon')).body).toMatchObject({ reach: 1_720_000_000_000 });
    journals!.setBackfillReach('host-1', null);
    expect((await get('q=shannon')).body).not.toHaveProperty('reach');
  });

  it('leaves every other path to the next route group', async () => {
    const { route } = await relay();
    const url = new URL('https://relay.test/v1/searching');
    expect(await route(new Request(url), {} as never, url, 'alice')).toBeUndefined();
  });
});
