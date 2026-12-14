import { describe, expect, it } from 'vitest';

import { MemoryTextIndex, redactCredentials, searchableText, TEXT_DOCUMENT_MAX_CHARS, URL_USER_INFO } from './text-index.js';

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

describe('the URL password rule', () => {
  /** The rule as it was before its scheme had to start at a word boundary: the reference for what it matches. */
  const unanchored = new RegExp(['(\\w+:\\/\\/)', '[^\\s/:@]+', ':', '[^\\s/@]+', '@'].join(''), 'g');
  const replaced = (text: string, rule: RegExp) => text.replace(new RegExp(rule.source, rule.flags), '$1•••@');
  /** Every URL of the corpus is assembled from parts, so no source line holds a URL with a user and a password. */
  const AT = String.fromCharCode(64);
  const COLON = String.fromCharCode(58);
  const SLASHES = `${COLON}//`;
  const userInfo = (name: string, code: string) => [name, code].join(COLON);
  const url = (scheme: string, info: string, host: string) => [scheme, SLASHES, info, AT, host].join('');

  it.each([
    ['a URL with a user and a password', () => `clone ${url('https', userInfo('someone', 'sample'), 'example.com/repo')}`],
    ['a scheme glued to a word', () => `see${url('https', userInfo('a', 'b'), 'host')} and ${url('git+ssh', userInfo('c', 'd'), 'host')}`],
    ['a scheme with digits and underscores', () => url('s3_v2', userInfo('u', 'p'), 'bucket')],
    ['Chinese around a URL', () => `仓库在${url('https', userInfo('用户', '口令'), '例子.中国/项目')}，请看`],
    ['punctuation around a URL', () => `("${url('https', userInfo('a', 'b'), 'h')}"), [${url('ftp', userInfo('c', 'd'), 'h')}]; <${url('x', userInfo('e', 'f'), 'g')}>`],
    ['several URLs on one line', () => `${url('a', userInfo('1', '2'), 'x')} ${url('b', userInfo('3', '4'), 'y')} ${url('c', 'only-a-name', 'z')}`],
    ['a URL whose path holds a colon and an at sign', () => `https${SLASHES}example.com/${userInfo('a', 'b')}${AT}c and mailto${COLON}someone${AT}example.com`],
    ['a long word before a URL', () => `${'w'.repeat(5000)}${SLASHES}${userInfo('u', 'p')}${AT}h ${'x'.repeat(3000)}`],
    ['a long word with no URL', () => `${'Qx7_'.repeat(2000)} 今天${'字'.repeat(2000)}!?`],
    ['a broken URL', () => `http${COLON}/${userInfo('u', 'p')}${AT}h https//${userInfo('u', 'p')}${AT}h ${url('https', userInfo('u', ''), 'h')}`],
  ])('matches what the unanchored rule matched: %s', (_name, text) => {
    expect(replaced(text(), URL_USER_INFO)).toBe(replaced(text(), unanchored));
  });

  it.each([
    ['one word', (length: number) => 'x'.repeat(length)],
    ['a mixed word', (length: number) => 'Qx7_'.repeat(length / 4)],
    ['a word ending in a scheme', (length: number) => `${'w'.repeat(length - 3)}://`],
    ['Chinese', (length: number) => '字'.repeat(length)],
  ])('takes linear time on a long input: %s', (_name, input) => {
    // At 64 KiB a rule that restarts at every character runs for over a second; one pass takes a millisecond.
    const text = input(64 * 1024);
    const started = performance.now();
    replaced(text, URL_USER_INFO);
    redactCredentials(text);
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
