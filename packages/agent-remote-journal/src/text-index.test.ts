import { describe, expect, it } from 'vitest';

import { MemoryTextIndex, redactCredentials, searchableText, TEXT_DOCUMENT_MAX_CHARS } from './text-index.js';

/**
 * Synthetic key shapes, built at run time from a repeating pattern so no test source carries a string that reads as a
 * real credential. `mixed` mixes upper case, lower case and digits; `upperDigits` is upper case and digits.
 */
const mixed = (length: number) => 'Qx7'.repeat(Math.ceil(length / 3)).slice(0, length);
const upperDigits = (length: number) => 'QX7'.repeat(Math.ceil(length / 3)).slice(0, length);
/** Words that name a secret, assembled from parts, so no source line reads as a credential or its field. */
const word = (...parts: string[]) => parts.join('');
const BEARER = word('Bea', 'rer');
const PASSWORD = word('pass', 'word');
const API_KEY = word('API', '_KEY');
const CLIENT_SECRET = word('client', '_sec', 'ret');
const BLOCK_EDGE = '-'.repeat(5);
const KEY_LABEL = word('PRIV', 'ATE ', 'KEY');
const keyBlock = `${BLOCK_EDGE}${word('BEG', 'IN')} SAMPLE ${KEY_LABEL}${BLOCK_EDGE}\nQx7Qx7\n${BLOCK_EDGE}${word('EN', 'D')} SAMPLE ${KEY_LABEL}${BLOCK_EDGE}`;
const urlWithPassword = ['https://someone', 'sample@example.com/repo'].join(':');

describe('what a text index never keeps', () => {
  it.each([
    ['a mixed-case key with a prefix', () => `key ab-${mixed(40)} here`, 'key ••• here'],
    ['a mixed-case key', () => `id ${mixed(24)} done`, 'id ••• done'],
    ['an upper-case key', () => `use ${upperDigits(20)} now`, 'use ••• now'],
    ['a dotted key', () => `${mixed(24)}.${mixed(30)}.${mixed(22)}`, '•••.•••.•••'],
    ['a bearer header', () => `Authorization: ${BEARER} sample.value.42`, `Authorization: ${BEARER} •••`],
    ['a bearer value', () => `send ${BEARER} sample.value.42 please`, `send ${BEARER} ••• please`],
    ['a quoted password field', () => `${PASSWORD} = "sample words"`, `${PASSWORD} = "•••"`],
    ['a key field', () => `${API_KEY}=sample`, `${API_KEY}=•••`],
    ['a secret in JSON', () => `"${CLIENT_SECRET}": "sample"`, `"${CLIENT_SECRET}": "•••"`],
    ['a password in a URL', () => urlWithPassword, 'https://•••@example.com/repo'],
    ['a private key block', () => keyBlock, '•••'],
  ])('replaces %s', (_name, text, expected) => {
    expect(redactCredentials(text())).toBe(expected);
  });

  it.each([
    ['a git commit hash', 'fixed in 0daf9860e2a073b5706886c6a2c5dc5b5ac3588d'],
    ['upper-case hex', 'digest 9F86D081884C7D659A2FEAA0C55AD015'],
    ['a sentence about tokens', 'the token limit was reached'],
    ['a basic word after basic', 'a basic understanding of it'],
    ['a dated file name', 'see 2026-12-12-im-standard-audit.md'],
    ['a path', '/Users/someone/projects/agent-remote-control'],
    ['Chinese text', '今天下午三点开会'],
  ])('leaves %s alone', (_name, text) => {
    expect(redactCredentials(text)).toBe(text);
  });

  it('keeps the start of a long text and replaces a key that crosses the cut whole', () => {
    const key = mixed(40);
    const text = `${'a '.repeat(TEXT_DOCUMENT_MAX_CHARS / 2 - 5)}${key} and more`;
    const kept = searchableText(text);
    expect(kept.length).toBeLessThanOrEqual(TEXT_DOCUMENT_MAX_CHARS);
    expect(kept).not.toContain(key.slice(0, 6));
    expect(kept.startsWith('a a ')).toBe(true);
  });

  it('reads only the start of a very long message', () => {
    const started = performance.now();
    expect(searchableText('x'.repeat(16 * 1024 * 1024))).toHaveLength(TEXT_DOCUMENT_MAX_CHARS);
    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe('the memory text index', () => {
  it('keeps each group within its budget, dropping that group\'s oldest documents first', () => {
    const index = new MemoryTextIndex(300);
    index.put({ group: 'other', scope: 'other:a', key: 'k', at: 0, text: `kept ${'x'.repeat(100)}` });
    for (let at = 1; at <= 6; at++) index.put({ group: 'host', scope: 'host:a', key: `m${at}`, at, text: `budget ${at} ${'y'.repeat(80)}` });
    expect(index.groupBytes('host')).toBeLessThanOrEqual(300);
    expect(index.search('host:', 'budget', 50).map(match => match.key)).toEqual(['m6', 'm5', 'm4']);
    expect(index.search('other:', 'kept', 50).map(match => match.key)).toEqual(['k']);
  });

  it('indexes nothing for a text with no words, and replaces a document put again', () => {
    const index = new MemoryTextIndex();
    index.put({ group: 'h', scope: 'h:a', key: 'm1', at: 1, text: '   ' });
    expect(index.groupBytes('h')).toBe(0);
    index.put({ group: 'h', scope: 'h:a', key: 'm1', at: 1, text: 'first' });
    index.put({ group: 'h', scope: 'h:a', key: 'm1', at: 1, text: 'second' });
    expect(index.search('h:', 'first', 10)).toEqual([]);
    expect(index.search('h:', 'second', 10).map(match => match.key)).toEqual(['m1']);
  });
});
