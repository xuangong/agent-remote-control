import { describe, expect, it } from 'vitest';
import { MEMORY_KEEP, PROFILE_CHARS, PROFILE_ENTRIES, RECALL_MAX } from '@orchardworks/agent-remote-protocol';
import { forgetIn, recallIn, rememberIn, settledTiers, type TierList } from './bot-memory.js';

const DAY = 24 * 60 * 60_000;
const empty = (): TierList => ({ profile: [], log: [], notes: [] });
let counter = 0;
const ids = () => `f${(0x10000000 + ++counter).toString(16)}`;
const fact = (n: number, text = `fact ${n}`) => ({ id: `f${n.toString(16).padStart(8, '0')}`, text });
const limits = MEMORY_KEEP.bot;

describe('memory tiers', () => {
  it('writes a note by default, kept for seven days', () => {
    const { tiers, entry } = rememberIn(empty(), { text: 'the build runs on the Linux host' }, 1_000, limits, ids);
    expect(entry.tier).toBe('note');
    expect(tiers.notes).toEqual([{ id: entry.id, text: 'the build runs on the Linux host', at: 1_000, expiresAt: 1_000 + 7 * DAY }]);
    expect(tiers.profile).toEqual([]);
  });

  it('keeps a note for the days asked, between one and thirty', () => {
    expect(rememberIn(empty(), { text: 'a', days: 2 }, 0, limits, ids).tiers.notes[0]!.expiresAt).toBe(2 * DAY);
    expect(rememberIn(empty(), { text: 'b', days: 90 }, 0, limits, ids).tiers.notes[0]!.expiresAt).toBe(30 * DAY);
  });

  it('drops a note once it has expired, and recall never returns it', () => {
    const { tiers } = rememberIn(empty(), { text: 'short lived', days: 1 }, 0, limits, ids);
    expect(recallIn(tiers, 'short', {}, DAY - 1)).toHaveLength(1);
    expect(recallIn(tiers, 'short', {}, DAY + 1)).toEqual([]);
    expect(settledTiers(tiers, DAY + 1, limits).notes).toEqual([]);
  });

  it('promotes a note to the profile by replacing it, keeping its id', () => {
    const first = rememberIn(empty(), { text: 'reply in Chinese' }, 0, limits, ids);
    const { tiers, entry } = rememberIn(first.tiers, { text: 'Reply in Chinese', tier: 'profile', replace: first.entry.id }, 5, limits, ids);
    expect(entry).toMatchObject({ id: first.entry.id, tier: 'profile' });
    expect(tiers.notes).toEqual([]);
    expect(tiers.profile.map(item => item.text)).toEqual(['Reply in Chinese']);
  });

  it('refuses a profile write past the entry cap', () => {
    const full: TierList = { ...empty(), profile: Array.from({ length: PROFILE_ENTRIES }, (_, n) => fact(n + 1)) };
    expect(() => rememberIn(full, { text: 'one more', tier: 'profile' }, 0, limits, ids)).toThrow(/profile holds 24 entries/);
    expect(rememberIn(full, { text: 'one more', tier: 'log' }, 0, limits, ids).tiers.log).toHaveLength(1);
  });

  it('refuses a profile write past the character cap', () => {
    const long = Array.from({ length: 13 }, (_, n) => fact(n + 1, `${n}`.padEnd(300, 'x')));
    expect(long.reduce((sum, item) => sum + item.text.length, 0)).toBeLessThanOrEqual(PROFILE_CHARS);
    expect(() => rememberIn({ ...empty(), profile: long }, { text: 'y'.repeat(200), tier: 'profile' }, 0, limits, ids)).toThrow(/4,000 characters/);
  });

  it('reads a list saved before the tiers as profile up to the cap and the rest as log, dropping nothing', () => {
    const old: TierList = { ...empty(), profile: Array.from({ length: 50 }, (_, n) => fact(n + 1)) };
    const tiers = settledTiers(old, 9, limits);
    expect(tiers.profile).toHaveLength(PROFILE_ENTRIES);
    expect(tiers.log.map(item => item.text)).toEqual(Array.from({ length: 26 }, (_, n) => `fact ${n + 25}`));
    expect(tiers.log.every(item => item.at === 9)).toBe(true);
    expect(recallIn(tiers, 'fact 50', {}, 9).map(item => item.tier)).toContain('log');
  });

  it('keeps the newest log entries when the log is full', () => {
    let tiers = empty();
    for (let n = 0; n < limits.log + 3; n++) tiers = rememberIn(tiers, { text: `entry ${n}`, tier: 'log' }, n, limits, ids).tiers;
    expect(tiers.log).toHaveLength(limits.log);
    expect(tiers.log[0]!.text).toBe('entry 3');
  });

  it('treats the same text twice as one entry, and moves it when another tier is named', () => {
    const one = rememberIn(empty(), { text: 'Ship on Fridays', tier: 'log' }, 0, limits, ids);
    expect(rememberIn(one.tiers, { text: 'ship on  fridays', tier: 'log' }, 1, limits, ids).tiers.log).toHaveLength(1);
    const moved = rememberIn(one.tiers, { text: 'ship on fridays', tier: 'profile' }, 1, limits, ids);
    expect(moved.tiers.log).toEqual([]);
    expect(moved.entry).toMatchObject({ id: one.entry.id, tier: 'profile' });
  });

  it('forgets an entry of any tier by id or text', () => {
    const one = rememberIn(empty(), { text: 'temporary', tier: 'log' }, 0, limits, ids);
    expect(forgetIn(one.tiers, one.entry.id, 0, limits).tiers.log).toEqual([]);
    expect(forgetIn(one.tiers, 'TEMPORARY', 0, limits).entry.tier).toBe('log');
    expect(() => forgetIn(one.tiers, 'nothing', 0, limits)).toThrow(/No entry/);
  });

  it('recalls by the words of the query, best match first, then newest', () => {
    let tiers = empty();
    tiers = rememberIn(tiers, { text: 'deploy uses the staging relay', tier: 'log' }, 1, limits, ids).tiers;
    tiers = rememberIn(tiers, { text: 'deploy on Friday', tier: 'log' }, 2, limits, ids).tiers;
    tiers = rememberIn(tiers, { text: 'staging relay is slow', tier: 'note' }, 3, limits, ids).tiers;
    tiers = rememberIn(tiers, { text: '用中文回答', tier: 'profile' }, 4, limits, ids).tiers;
    expect(recallIn(tiers, 'deploy staging', {}, 5).map(item => item.text)).toEqual(['deploy uses the staging relay', 'staging relay is slow', 'deploy on Friday']);
    expect(recallIn(tiers, '中文', {}, 5).map(item => item.tier)).toEqual(['profile']);
    expect(recallIn(tiers, 'deploy', { tier: 'note' }, 5)).toEqual([]);
  });

  it('answers twenty entries by default and fifty at most', () => {
    let tiers = empty();
    for (let n = 0; n < 60; n++) tiers = rememberIn(tiers, { text: `item ${n}`, tier: 'log' }, n, limits, ids).tiers;
    expect(recallIn(tiers, 'item', {}, 100)).toHaveLength(20);
    expect(recallIn(tiers, 'item', { limit: 500 }, 100)).toHaveLength(RECALL_MAX);
    expect(recallIn(tiers, 'item', {}, 100)[0]!.text).toBe('item 59');
  });

  it('keeps the person\'s smaller limits', () => {
    let tiers = empty();
    for (let n = 0; n < MEMORY_KEEP.person.note + 2; n++) tiers = rememberIn(tiers, { text: `note ${n}` }, n, MEMORY_KEEP.person, ids).tiers;
    expect(tiers.notes).toHaveLength(MEMORY_KEEP.person.note);
  });
});
