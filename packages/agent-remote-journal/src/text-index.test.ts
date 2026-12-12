import { describe, expect, it } from 'vitest';

import { MemoryTextIndex, redactCredentials, searchableText, TEXT_DOCUMENT_MAX_CHARS } from './text-index.js';

describe('what a text index never keeps', () => {
  it.each([
    ['an OpenAI or Anthropic key', 'key sk-ant-api03-AbCdEfGhIjKlMnOp1234 here', 'key ••• here'],
    ['a GitHub token', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789', '•••'],
    ['a fine-grained GitHub token', 'github_pat_11ABCDEFG0123456789_abcdefghij', '•••'],
    ['a GitLab token', 'glpat-abcdefghij0123456789', '•••'],
    ['a Slack token', 'xoxb-1234567890-abcdefghij', '•••'],
    ['an AWS access key', 'AKIAABCDEFGHIJKLMNOP', '•••'],
    ['a Google API key', 'AIzaSyA-abcdefghijklmnopqrstuvwxyz0123', '•••'],
    ['a JSON Web Token', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N', '•••'],
    ['a bearer header', 'Authorization: Bearer abc.def-ghi_jkl012', 'Authorization: Bearer •••'],
    ['a password field', 'password = "correct horse"', 'password = "•••" horse"'],
    ['an API key field', 'API_KEY=s3cr3t-value', 'API_KEY=•••'],
    ['a client secret in JSON', '"client_secret": "abcd1234"', '"client_secret": "•••"'],
    ['credentials in a URL', 'https://alice:hunter2@example.com/repo', 'https://•••@example.com/repo'],
    ['a private key', '-----BEGIN OPENSSH PRIVATE KEY-----\nb3Blbn\n-----END OPENSSH PRIVATE KEY-----', '•••'],
    ['a long mixed-case token', 'id Ab3dEf6hIj9lMn2pQr5tUv8xYz1bCd4fGh done', 'id ••• done'],
  ])('replaces %s', (_name, text, expected) => {
    expect(redactCredentials(text)).toBe(expected);
  });

  it.each([
    ['a git commit hash', 'fixed in 3f2a9c1d4e5b6a7980c1d2e3f4a5b6c7d8e9f001'],
    ['a sentence about tokens', 'the token limit was reached'],
    ['a path', '/Users/me/projects/agent-remote-control/packages'],
    ['Chinese text', '今天下午三点开会'],
  ])('leaves %s alone', (_name, text) => {
    expect(redactCredentials(text)).toBe(text);
  });

  it('keeps the start of a long text and replaces a credential that crosses the cut whole', () => {
    const key = 'sk-ant-api03-AbCdEfGhIjKlMnOp1234';
    const text = `${'a '.repeat(TEXT_DOCUMENT_MAX_CHARS / 2 - 5)}${key} and more`;
    const kept = searchableText(text);
    expect(kept.length).toBeLessThanOrEqual(TEXT_DOCUMENT_MAX_CHARS);
    expect(kept).not.toContain('sk-ant');
    expect(kept.endsWith('•••') || kept.endsWith('a ')).toBe(true);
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
