import { readFileSync } from 'node:fs';
import { Value } from '@sinclair/typebox/value';
import { describe, expect, it } from 'vitest';
import { fitProfile, isAccountLibrary, isTeamHostCall, MemoryShelf, noteExpiry, PROFILE_CHARS, PROFILE_ENTRIES, TeamInbox } from './index.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/memory-tiers.v1.json', import.meta.url), 'utf8'));
const DAY = 24 * 60 * 60_000;

describe('memory tiers on the wire', () => {
  it('accepts remember with a tier and days, and recall with its bounds', () => {
    for (const call of fixture.calls.valid) expect(isTeamHostCall(call)).toBe(true);
    for (const call of fixture.calls.invalid) expect(isTeamHostCall(call)).toBe(false);
  });
  it('keeps dated log entries and notes on a bot\'s inbox and in the account library', () => {
    for (const shelf of fixture.shelves.valid) expect(Value.Check(MemoryShelf, shelf)).toBe(true);
    for (const shelf of fixture.shelves.invalid) expect(Value.Check(MemoryShelf, shelf)).toBe(false);
    const [, shelf] = fixture.shelves.valid;
    expect(Value.Check(TeamInbox, { botId: 'b_' + '0'.repeat(32), memory: shelf })).toBe(true);
    expect(isAccountLibrary({ about: [], aboutShelf: shelf, skills: [] })).toBe(true);
  });
});

describe('the profile', () => {
  it('is the longest prefix within 24 entries and 4,000 characters; the rest is read as log', () => {
    const entries = (count: number, size: number) => Array.from({ length: count }, (_, index) => ({ text: `${index}`.padEnd(size, '.') }));
    expect(fitProfile(entries(30, 10))).toMatchObject({ profile: { length: PROFILE_ENTRIES }, overflow: { length: 6 } });
    expect(fitProfile(entries(20, 300)).profile).toHaveLength(Math.floor(PROFILE_CHARS / 300));
    expect(fitProfile([]).profile).toEqual([]);
  });
  it('lets a note last one to thirty days, seven by default', () => {
    expect(noteExpiry(0, undefined)).toBe(7 * DAY);
    expect(noteExpiry(0, 0)).toBe(DAY);
    expect(noteExpiry(0, 45)).toBe(30 * DAY);
  });
});
