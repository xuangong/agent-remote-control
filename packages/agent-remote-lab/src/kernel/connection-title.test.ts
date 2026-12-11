import { describe, expect, it } from 'vitest';
import { translator } from '@orchardworks/agent-client';
import { CONNECTING_GRACE_MS, connectionTitle, lastKnownWords } from './connection-title.js';

describe('the connection title of every screen', () => {
  it.each([
    ['the browser has no network, at once', { browserOnline: false, link: 'offline', downForMs: 0 }, 'waiting_network'],
    ['the browser has no network while the Relay asked to sign in', { browserOnline: false, link: 'sign_in', downForMs: 0 }, 'waiting_network'],
    ['the link went down a moment ago, a quick socket swap', { browserOnline: true, link: 'offline', downForMs: CONNECTING_GRACE_MS - 1 }, undefined],
    ['the link has been down for the grace', { browserOnline: true, link: 'offline', downForMs: CONNECTING_GRACE_MS }, 'connecting'],
    ['the link is up', { browserOnline: true, link: 'online', downForMs: 0 }, undefined],
    ['the Relay asked to sign in again, which has its own notice', { browserOnline: true, link: 'sign_in', downForMs: 60_000 }, undefined],
  ] as const)('%s: %s', (_name, facts, title) => {
    expect(connectionTitle(facts)).toBe(title);
  });

  it('is shown within a second of the link going down', () => {
    expect(CONNECTING_GRACE_MS).toBeLessThanOrEqual(1000);
  });
});

describe('a live status while the connection is down', () => {
  const en = translator('en'), zh = translator('zh');
  const at = Date.UTC(2026, 11, 12, 8, 0);

  it('is the last one known, with how long ago it was live', () => {
    expect(lastKnownWords('Working', { lastLiveAt: at, now: at + 20_000 }, en)).toBe('Last known: Working, just now');
    expect(lastKnownWords('Working', { lastLiveAt: at, now: at + 5 * 60_000 + 10_000 }, en)).toBe('Last known: Working, 5 min ago');
    expect(lastKnownWords('工作中', { lastLiveAt: at, now: at + 2 * 60_000 }, zh)).toBe('最后在线时：工作中，2 分钟前');
    expect(lastKnownWords('工作中', { lastLiveAt: at, now: at + 30_000 }, zh)).toBe('最后在线时：工作中，刚刚');
  });

  it('gives the time of day after an hour', () => {
    const words = lastKnownWords('Working', { lastLiveAt: at, now: at + 2 * 3_600_000 }, en, 'en');
    expect(words).toBe(`Last known: Working, ${new Date(at).toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit' })}`);
  });

  it('has no age when this page was never connected', () => {
    expect(lastKnownWords('Working', { now: at }, en)).toBe('Last known: Working');
    expect(lastKnownWords('工作中', { now: at }, zh)).toBe('最后在线时：工作中');
  });
});
