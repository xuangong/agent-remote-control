import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

import { isMessageSearchResult, isMessageSearchSnippet, messageMatchesTerms, messageSearchPath, messageSearchTerms, messageSnippet, parseMessageSearchRequest } from './message-search.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/message-search.v1.json', import.meta.url), 'utf8'));

it('reads every valid search request of the fixture, and none of the invalid ones', () => {
  for (const { query, request } of fixture.request.valid) expect(parseMessageSearchRequest(new URLSearchParams(query))).toEqual(request);
  for (const query of fixture.request.invalid) expect(parseMessageSearchRequest(new URLSearchParams(query)), query).toBeUndefined();
});

it('writes a request the route reads back', () => {
  for (const { request } of fixture.request.valid) {
    const path = messageSearchPath(request);
    expect(path.startsWith('v1/search?')).toBe(true);
    expect(parseMessageSearchRequest(new URL(path, 'https://relay.test/').searchParams)).toEqual(request);
  }
});

it('accepts every valid answer of the fixture and the exchange, and none of the invalid ones', () => {
  for (const result of [...fixture.result.valid, fixture.exchange.response]) expect(isMessageSearchResult(result)).toBe(true);
  for (const result of fixture.result.invalid) expect(isMessageSearchResult(result), JSON.stringify(result)).toBe(false);
});

it('matches every word of a query in any order, whatever its case', () => {
  const terms = messageSearchTerms('  Station   SHANNON shannon ');
  expect(terms).toEqual(['station', 'shannon']);
  expect(messageMatchesTerms('We met Shannon at the station', terms)).toBe(true);
  expect(messageMatchesTerms('We met Shannon', terms)).toBe(false);
  expect(messageMatchesTerms('anything', [])).toBe(false);
  expect(messageSearchTerms('a b c d e f g h i j')).toHaveLength(8);
});

it('cuts an excerpt around the first match, on one line, and marks every word it shows', () => {
  const text = `${'x'.repeat(100)} Shannon met\nshannon ${'y'.repeat(300)}`;
  const snippet = messageSnippet(text, ['shannon']);
  expect(snippet.text.startsWith('…')).toBe(true);
  expect(snippet.text.endsWith('…')).toBe(true);
  expect(snippet.text).not.toContain('\n');
  expect(snippet.highlights.map(([start, end]) => snippet.text.slice(start, end))).toEqual(['Shannon', 'shannon']);
  expect(messageSnippet('abcabc', ['abc', 'bca']).highlights).toEqual([[0, 6]]);
  expect(isMessageSearchSnippet(messageSnippet(text, ['shannon', 'met']))).toBe(true);
});
