import { readFileSync } from 'node:fs';

import type { MessageSearchMatch } from '@orchardworks/agent-remote-protocol';
import { describe, expect, it } from 'vitest';

import { DeviceStore } from '../device-store.js';
import { buildEntry, buildStoredRecord, memoryDeviceDatabase, TEST_RELAY_URL } from '../testing/index.js';
import { searchMessages, searchRelayMessages, storedMessageMatches } from './message-search.js';

const fixture = JSON.parse(readFileSync(new URL('../../../agent-remote-protocol/src/fixtures/message-search.v1.json', import.meta.url), 'utf8'));

/** A record of one chat whose messages are `texts`, each a minute after the one before. */
function chat(nativeSessionId: string, texts: string[], updatedAt = 1) {
  const record = buildStoredRecord({ nativeSessionId, rows: 0, updatedAt });
  return { ...record, entries: texts.map((text, index) => ({ ...buildEntry(index + 1, text), timestamp: new Date(1_725_000_000_000 + index * 60_000).toISOString() })) };
}

describe('the Relay search from the client', () => {
  it('asks the route with the request and reads the answer of the fixture exchange', async () => {
    const asked: string[] = [];
    const fetcher = (async (url: URL) => { asked.push(url.href); return Response.json(fixture.exchange.response); }) as unknown as typeof fetch;
    expect(await searchRelayMessages('https://relay.test/u/abc', { query: 'shannon', limit: 10 }, { fetch: fetcher })).toEqual(fixture.exchange.response);
    expect(asked).toEqual([`https://relay.test/u/abc/v1/search?${fixture.exchange.query}`]);
  });

  it('refuses an answer that is not a search result, and a refusal', async () => {
    for (const reply of [Response.json(fixture.result.invalid[0]), new Response('{}', { status: 503 })]) {
      await expect(searchRelayMessages('https://relay.test/', { query: 'a', limit: 1 }, { fetch: (async () => reply) as unknown as typeof fetch })).rejects.toThrow();
    }
  });
});

describe('the chats a device keeps', () => {
  it('finds messages by every word, newest first, with the entry key the timeline reveals', () => {
    const records = [chat('one', ['We met Shannon at the station', 'tool output']), chat('two', ['nothing', 'Shannon again at the station'])];
    const matches = storedMessageMatches(records, { query: 'station shannon', limit: 10 });
    expect(matches.map(match => [match.nativeSessionId, match.itemKey, match.snippet.text])).toEqual([
      ['two', 'm2', 'Shannon again at the station'], ['one', 'm1', 'We met Shannon at the station']]);
    expect(matches[0]).toMatchObject({ hostId: 'local', providerId: 'codex', at: 1_725_000_060_000 });
    expect(storedMessageMatches(records, { query: 'station', limit: 1 })).toHaveLength(1);
  });

  it('reads every record of the Relay, from memory and from disk, newest first, and keeps what it read from disk out of memory', async () => {
    const database = memoryDeviceDatabase();
    const first = new DeviceStore({ database });
    first.put(chat('old', ['alpha'], 10));
    first.put(chat('new', ['alpha'], 20));
    first.put({ ...chat('elsewhere', ['alpha'], 30), relayUrl: 'https://other.test/', key: JSON.stringify(['https://other.test/', ['local', 'codex', 'elsewhere']]) });
    await first.flush();
    const page = new DeviceStore({ database });
    page.put(chat('held', ['alpha'], 5));
    const seen: string[] = [];
    await page.scan(TEST_RELAY_URL, record => { seen.push(JSON.parse(record.key)[1][2]); });
    expect(seen).toEqual(['held', 'new', 'old']);
    expect(page.read(TEST_RELAY_URL, ['local', 'codex', 'new'])).toBeUndefined();
  });
});

describe('one search for the palette', () => {
  const relayMatch: MessageSearchMatch = { hostId: 'h', providerId: 'codex', nativeSessionId: 's', itemKey: 'm1', at: 5, snippet: { text: 'x', highlights: [] } };
  const deviceMatch: MessageSearchMatch = { ...relayMatch, itemKey: 'm2', at: 9 };

  it('takes the Relay\'s complete answer alone', async () => {
    const answer = await searchMessages({ query: 'x', limit: 10 }, { relay: async () => ({ matches: [relayMatch], complete: true }), device: async () => { throw new Error('not asked'); } });
    expect(answer).toEqual({ matches: [relayMatch], source: 'relay', complete: true });
  });

  it('answers from the device when the Relay cannot be reached, and adds the device to a partial answer, each message once', async () => {
    expect(await searchMessages({ query: 'x', limit: 10 }, { relay: async () => { throw new TypeError('offline'); }, device: async () => [deviceMatch] }))
      .toEqual({ matches: [deviceMatch], source: 'device', complete: false });
    expect(await searchMessages({ query: 'x', limit: 10 }, { relay: async () => ({ matches: [relayMatch], complete: false }), device: async () => [relayMatch, deviceMatch] }))
      .toEqual({ matches: [deviceMatch, relayMatch], source: 'relay', complete: false });
  });

  it('carries the Relay\'s reach with a whole or a partial answer, and none without it', async () => {
    const reach = Date.UTC(2026, 11, 3);
    expect(await searchMessages({ query: 'x', limit: 10 }, { relay: async () => ({ matches: [relayMatch], complete: true, reach }), device: async () => { throw new Error('not asked'); } }))
      .toEqual({ matches: [relayMatch], source: 'relay', complete: true, reach });
    expect(await searchMessages({ query: 'x', limit: 10 }, { relay: async () => ({ matches: [relayMatch], complete: false, reach }), device: async () => [deviceMatch] }))
      .toEqual({ matches: [deviceMatch, relayMatch], source: 'relay', complete: false, reach });
    expect(await searchMessages({ query: 'x', limit: 10 }, { relay: async () => { throw new TypeError('offline'); }, device: async () => [] })).not.toHaveProperty('reach');
  });

  it('stops when the search was given up', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(searchMessages({ query: 'x', limit: 10 }, { relay: async () => { throw new Error('aborted'); }, device: async () => [] }, controller.signal)).rejects.toThrow();
  });
});
