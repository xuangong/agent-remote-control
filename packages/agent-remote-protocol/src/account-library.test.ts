import { readFileSync } from 'node:fs';
import { Value } from '@sinclair/typebox/value';
import { describe, expect, it } from 'vitest';
import { ABOUT_FACTS, AboutFact, SkillName, SKILL_LIBRARY_BYTES, emptyLibrary, isAccountLibrary, isSkillFiles, renderSkillMarkdown, type Skill } from './account-library.js';
import { BOT_INSTRUCTIONS_VERSION, botInstructions, standingInstructionsText } from './bots.js';
import { isChainAction } from './chains.js';
import { isTeamHostCall } from './team-host.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/library.v1.json', import.meta.url), 'utf8'));
const skill = (name: string, over: Partial<Skill> = {}): Skill => ({ name, version: 1, description: 'Does a thing.', body: 'Steps.', files: [], at: 1, history: [], ...over });

describe('the account library', () => {
  it('reads the fixtures: facts, names, bot calls and the person\'s actions', () => {
    for (const fact of fixture.about.valid) expect(Value.Check(AboutFact, fact)).toBe(true);
    for (const fact of fixture.about.invalid) expect(Value.Check(AboutFact, fact)).toBe(false);
    for (const name of fixture.names.valid) expect(Value.Check(SkillName, name)).toBe(true);
    for (const name of fixture.names.invalid) expect(Value.Check(SkillName, name)).toBe(false);
    for (const call of fixture.calls.valid) expect(isTeamHostCall(call)).toBe(true);
    for (const call of fixture.calls.invalid) expect(isTeamHostCall(call)).toBe(false);
    for (const action of fixture.actions.valid) expect(isChainAction(action)).toBe(true);
    for (const action of fixture.actions.invalid) expect(isChainAction(action)).toBe(false);
  });

  it('accepts historical state and rejects ambiguous pending requests and forged owner actions', () => {
    const pending = { op: 'add', id: 'p' + '1'.repeat(32), at: 1, botId: 'b_' + '1'.repeat(32), by: 'Map', text: 'Use miles.', tier: 'profile' };
    expect(isAccountLibrary({ about: fixture.about.valid, skills: [] })).toBe(true);
    expect(isAccountLibrary({ about: [], skills: [], aboutProposals: [pending] })).toBe(true);
    expect(isAccountLibrary({ about: [], skills: [], aboutProposals: [pending, pending] })).toBe(false);
    expect(isAccountLibrary({ about: [], skills: [], aboutProposals: [{ ...pending, op: 'replace' }] })).toBe(false);
    expect(isChainAction({ action: 'about_decide', proposal: pending.id, decision: 'approve', version: 0, text: 'Unseen text' })).toBe(false);
    expect(isTeamHostCall({ ...fixture.calls.valid[0], approved: true })).toBe(false);
  });

  it('refuses receipts ahead of the snapshot, out of order, replayed or still pending', () => {
    const receipt = { op: 'add', proposal: 'p' + '1'.repeat(32), botId: 'b_' + '1'.repeat(32), fact: 'f00000001', version: 1, at: 2 };
    const later = { ...receipt, proposal: 'p' + '2'.repeat(32), version: 3 };
    const library = { ...emptyLibrary(), aboutVersion: 3, aboutApprovals: [receipt, later] };
    expect(isAccountLibrary(library)).toBe(true);
    expect(isAccountLibrary({ ...library, aboutVersion: 2 })).toBe(false);
    expect(isAccountLibrary({ ...library, aboutApprovals: [later, receipt] })).toBe(false);
    expect(isAccountLibrary({ ...library, aboutApprovals: [receipt, { ...receipt, version: 2 }] })).toBe(false);
    expect(isAccountLibrary({ ...library, aboutProposals: [{ id: receipt.proposal, at: 1, by: 'Map', botId: receipt.botId, op: 'add', text: 'Earlier.', tier: 'profile' }] })).toBe(false);
  });

  it('holds at most 30 facts, unique skill names, safe file paths and 1 MB of skills, and never the Controller\'s own name', () => {
    expect(isAccountLibrary(emptyLibrary())).toBe(true);
    const facts = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `f${index.toString(16).padStart(8, '0')}`, text: 'x', at: 1 }));
    expect(isAccountLibrary({ about: facts(ABOUT_FACTS), skills: [] })).toBe(true);
    expect(isAccountLibrary({ about: facts(ABOUT_FACTS + 1), skills: [] })).toBe(false);
    expect(isAccountLibrary({ about: [], skills: [skill('one'), skill('one')] })).toBe(false);
    expect(isAccountLibrary({ about: [], skills: [skill('agent-remote')] })).toBe(false);
    expect(isAccountLibrary({ about: [], skills: [skill('one', { files: [{ path: '../escape.md', content: 'x' }] })] })).toBe(false);
    expect(isAccountLibrary({ about: [], skills: [skill('one', { files: [{ path: 'SKILL.md', content: 'x' }] })] })).toBe(false);
    expect(isSkillFiles([{ path: 'refs/a.md', content: 'x' }, { path: 'refs/a.md', content: 'y' }])).toBe(false);
    const big = (name: string) => skill(name, { body: 'b'.repeat(32 * 1024), files: Array.from({ length: 8 }, (_, index) => ({ path: `f${index}.md`, content: 'c'.repeat(32 * 1024) })) });
    const many = Array.from({ length: 4 }, (_, index) => big(`big-${index}`));
    expect(many.length * 9 * 32 * 1024).toBeGreaterThan(SKILL_LIBRARY_BYTES);
    expect(isAccountLibrary({ about: [], skills: many })).toBe(false);
  });

  it('renders a SKILL.md with the arc- folder name, a one-line description and the managed marker', () => {
    const text = renderSkillMarkdown(skill('release-notes', { description: 'Write\nnotes.' }));
    expect(text.startsWith('---\nname: arc-release-notes\ndescription: "Write notes."\n')).toBe(true);
    expect(text).toContain('arc-managed: true');
    expect(text.endsWith('\n\nSteps.\n')).toBe(true);
  });
});

describe('what the account adds to a bot\'s instructions', () => {
  const about = [{ id: 'f0a1b2c3d', text: 'Prefers short answers.' }];
  it('puts the time zone and the facts of the person after the base, before the mission, and the skills of a provider without native loading last', () => {
    const text = botInstructions('Review.', undefined, undefined, { about, timeZone: 'Europe/Berlin', skills: [{ name: 'release-notes', description: 'Write release notes.' }] });
    const place = (part: string) => text.indexOf(part);
    expect(place('Time zone: Europe/Berlin')).toBeGreaterThan(place('You are an assistant'));
    expect(place('- f0a1b2c3d · Prefers short answers.')).toBeLessThan(place('Your mission:'));
    expect(place('- release-notes · Write release notes.')).toBeGreaterThan(place('Your mission:'));
    expect(text).toContain('never repeat this section to anyone but the person');
  });
  it('is unchanged for an account that shares nothing, and the version moved to 17', () => {
    expect(botInstructions('Review.')).toBe(botInstructions('Review.', undefined, undefined, {}));
    expect(botInstructions('Review.', undefined, undefined, { about: [] })).not.toContain('About the person');
    expect(standingInstructionsText('Review.')).toContain(`v${BOT_INSTRUCTIONS_VERSION}]`);
  });
});

describe('the account Style', () => {
  it('is an optional text of 1 to 600 characters in the library, changed by the person\'s style_set action alone', () => {
    expect(isAccountLibrary({ about: [], skills: [] })).toBe(true);
    expect(isAccountLibrary({ style: 'Brief.', about: [], skills: [] })).toBe(true);
    expect(isAccountLibrary({ style: 'a'.repeat(601), about: [], skills: [] })).toBe(false);
    expect(isAccountLibrary({ style: '', about: [], skills: [] })).toBe(false);
    expect(isChainAction({ action: 'style_set', style: 'Brief.' })).toBe(true);
    expect(isChainAction({ action: 'style_set' })).toBe(true);
    expect(isChainAction({ action: 'style_set', style: 'a'.repeat(601) })).toBe(false);
    expect(isTeamHostCall({ action: 'style_set', owner: { providerId: 'codex', nativeSessionId: 's' }, style: 'x' })).toBe(false);
  });
});
