import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Value } from '@sinclair/typebox/value';
import { accountContext, AboutFact, isAccountLibrary, Skill } from './account-library.js';
import { botInstructions, BotFact, standingDelta, toldOf } from './bots.js';
import { isChainAction } from './chains.js';
import { isRoutine, RoutineRun } from './routines.js';
import { isRecordReview, ReviewLogEntry, reviewReason, REVIEW_LOG_KEPT, REVIEW_MIN_GAP_MS, REVIEW_MIN_TURNS, REVIEW_QUIET_MINUTES, REVIEW_READ_CHARS, REVIEW_RUNS_PER_DAY, REVIEW_WRITES } from './review.js';
import { isTeamHostCall } from './team-host.js';
import { isUnattendedSettings } from './unattended.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/review.v1.json', import.meta.url), 'utf8'));

describe('the arguments of record_review', () => {
  it('accept the writes the fixture records, and nothing a review may not do', () => {
    expect(isRecordReview(fixture.record)).toBe(true);
    expect(isRecordReview({})).toBe(true);
    for (const { call } of fixture.rejected) expect(isRecordReview(call), JSON.stringify(call).slice(0, 60)).toBe(false);
  });
  it('travel as the host call of a review session, with the Host\'s verdict on each quote', () => {
    expect(isTeamHostCall(fixture.hostCall)).toBe(true);
    expect(isTeamHostCall({ ...fixture.hostCall, forget: 'f0a1b2c3d' })).toBe(false);
    expect(isTeamHostCall({ ...fixture.hostCall, memory: Array.from({ length: REVIEW_WRITES.memory + 1 }, () => ({ text: 'x y z.' })) })).toBe(false);
  });
  it('says what a review saved and rejected in one short line', () => {
    expect(reviewReason({ saved: 2, rejected: [] })).toBe('saved 2');
    expect(reviewReason({ saved: 2, rejected: [{ what: 'a', reason: 'b' }] })).toBe('saved 2, rejected 1');
  });
});

describe('what a review leaves in the records', () => {
  it('marks a memory fact, a fact about the person and a skill as written on review, and a routine as the review routine', () => {
    expect(Value.Check(BotFact, fixture.fact)).toBe(true);
    expect(Value.Check(BotFact, { ...fixture.fact, via: 'bot' })).toBe(false);
    expect(Value.Check(AboutFact, { ...fixture.fact, by: 'Chief', at: 5 })).toBe(true);
    expect(isAccountLibrary({ about: [{ ...fixture.fact, by: 'Chief' }], skills: [{ name: 'release-notes', version: 1, description: 'Notes.', body: 'Steps.', files: [], by: 'Chief', at: 1, via: 'review', history: [] }] })).toBe(true);
    expect(Value.Check(Skill, { name: 'release-notes', version: 1, description: 'Notes.', body: 'Steps.', files: [], at: 1, via: 'self', history: [] })).toBe(false);
    expect(isRoutine(fixture.routine)).toBe(true);
    expect(isRoutine({ ...fixture.routine, review: false })).toBe(false);
  });
  it('keeps a journal of at most thirty entries, each a plain add or replace', () => {
    expect(REVIEW_LOG_KEPT).toBe(30);
    for (const entry of fixture.log) expect(Value.Check(ReviewLogEntry, entry)).toBe(true);
    expect(Value.Check(ReviewLogEntry, { ...fixture.log[0], op: 'delete' })).toBe(false);
  });
  it('is undone by the person\'s audit action, and switched off in the unattended settings', () => {
    expect(isChainAction({ action: 'review_undo', botId: 'b_' + '1'.repeat(32), entry: 0 })).toBe(true);
    expect(isChainAction({ action: 'review_undo', botId: 'nope', entry: 0 })).toBe(false);
    expect(isChainAction({ action: 'set_unattended', patch: { reflection: false } })).toBe(true);
    expect(isUnattendedSettings({ reflection: false })).toBe(true);
    expect(isUnattendedSettings({ reflection: true })).toBe(false);
  });
  it('keeps the thresholds of the schedule', () => {
    expect(REVIEW_MIN_TURNS).toBe(6); expect(REVIEW_QUIET_MINUTES).toBe(10); expect(REVIEW_MIN_GAP_MS).toBe(4 * 3_600_000); expect(REVIEW_RUNS_PER_DAY).toBe(3); expect(REVIEW_READ_CHARS).toBe(60_000);
  });
  it('marks private memory but excludes proposed account facts from a delta', () => {
    const delta = standingDelta(toldOf([], {}), [fixture.fact], { about: [{ id: 'f0000000a', text: 'Lives in Berlin.', via: 'review' }] });
    expect(delta).toMatchObject({ kind: 'note' });
    const text = (delta as { text: string }).text;
    expect(text).toContain('+ f0a1b2c3d · on review · The repo uses pnpm workspaces.');
    expect(text).not.toContain('Lives in Berlin.');
  });
  it('withdraws a previously delivered proposal by id and filters old cached shares even on first input', () => {
    const old = { id: 'f0000000a', text: 'Use the map template.' };
    const global = { id: 'f0000000b', text: 'Reply in Chinese.' };
    const share = { about: [{ ...old, via: 'review' as const }, global], skills: [] };
    expect(accountContext(share, 'codex')).toEqual({ about: [global] });
    expect(botInstructions(undefined, [], {}, share)).not.toContain(old.text);
    expect(botInstructions(undefined, [], {}, share)).toContain(global.text);
    const delta = standingDelta(toldOf([], { about: [old, global] }), [], share);
    expect(delta).toMatchObject({ kind: 'note', text: expect.stringContaining('- f0000000a') });
    expect(JSON.stringify(delta)).not.toContain(old.text);
    expect(standingDelta(toldOf([], share), [], share)).toEqual({ kind: 'none' });
  });
});

describe('the model for background work', () => {
  const policy = JSON.parse(readFileSync(new URL('./fixtures/background-model.v1.json', import.meta.url), 'utf8'));
  it('is a setting by provider and by bot, removed by null in the patch', () => {
    expect(isUnattendedSettings(policy.settings)).toBe(true);
    expect(isChainAction(policy.patch)).toBe(true);
    for (const settings of policy.rejected.settings) expect(isUnattendedSettings(settings)).toBe(false);
    for (const patch of policy.rejected.patch) expect(isChainAction(patch)).toBe(false);
  });
  it('is said by each run, which an older run without it still passes', () => {
    for (const run of policy.runs) expect(Value.Check(RoutineRun, run)).toBe(true);
    for (const run of policy.rejected.runs) expect(Value.Check(RoutineRun, run)).toBe(false);
  });
});
