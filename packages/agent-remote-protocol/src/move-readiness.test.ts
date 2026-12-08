import { describe, expect, it } from 'vitest';
import { isFolderRepository, isMoveReadiness, moveReadiness, moveReadinessReason, moveReadinessWords, MOVE_READINESS_CHECKS, MOVE_READINESS_CODES, normalizeRemoteUrl, type FolderRepository, type MoveReadinessFacts } from './index.js';

describe('normalizeRemoteUrl', () => {
  it('reads the https, ssh and scp forms of one repository as the same', () => {
    const forms = ['https://github.com/Orchard/Parser.git', 'https://github.com/orchard/parser', 'https://github.com/orchard/parser/', 'http://github.com/orchard/parser.git',
      'git@github.com:orchard/parser.git', 'github.com:orchard/parser', 'ssh://git@github.com/orchard/parser.git', 'ssh://git@github.com:22/orchard/parser', 'git://github.com/orchard/parser.git',
      'git+ssh://git@github.com/orchard/parser.git'];
    expect(new Set(forms.map(normalizeRemoteUrl))).toEqual(new Set(['github.com/orchard/parser']));
  });
  it('drops credentials, so they never reach a comparison or an answer', () => {
    expect(normalizeRemoteUrl('https://x-access-token:ghp_secret@github.com/orchard/parser.git')).toBe('github.com/orchard/parser');
    expect(normalizeRemoteUrl('https://user:p%40ss@gitlab.example.com/group/sub/repo.git')).toBe('gitlab.example.com/group/sub/repo');
  });
  it('keeps different owners, repositories and hosts apart', () => {
    expect(normalizeRemoteUrl('git@github.com:orchard/parser.git')).not.toBe(normalizeRemoteUrl('git@github.com:orchard/lexer.git'));
    expect(normalizeRemoteUrl('git@github.com:orchard/parser.git')).not.toBe(normalizeRemoteUrl('git@github.com:fork/parser.git'));
    expect(normalizeRemoteUrl('git@github.com:orchard/parser.git')).not.toBe(normalizeRemoteUrl('git@gitlab.com:orchard/parser.git'));
  });
  it('reads a local repository as its path, with or without file://', () => {
    expect(normalizeRemoteUrl('/srv/git/parser.git')).toBe('/srv/git/parser');
    expect(normalizeRemoteUrl('file:///srv/git/parser.git/')).toBe('/srv/git/parser');
    expect(normalizeRemoteUrl('C:\\repos\\parser.git')).toBe('c:/repos/parser');
  });
  it('reads nothing from an empty or broken URL', () => {
    expect(normalizeRemoteUrl('  ')).toBeUndefined();
    expect(normalizeRemoteUrl('https://')).toBeUndefined();
  });
});

const repo = (patch: Partial<NonNullable<FolderRepository['repository']>> = {}): FolderRepository => ({ folder: true, repository: { remotes: [{ name: 'origin', repository: 'github.com/orchard/parser' }], changes: 0, ...patch } });
const facts = (patch: Partial<MoveReadinessFacts> = {}): MoveReadinessFacts => ({ target: repo({ branch: { remote: 'origin', state: 'found' } }), source: ['github.com/orchard/parser'], branch: 'move/parser', providerPresent: true, ...patch });
const state = (readiness: ReturnType<typeof moveReadiness>) => Object.fromEntries(readiness.checks.map(check => [check.key, check.code ? `${check.state} ${check.code}` : check.state]));

describe('moveReadiness', () => {
  it('passes a clean clone of the same repository that reaches the branch, with the agent', () => {
    const readiness = moveReadiness(facts());
    expect(readiness.ready).toBe(true);
    expect(readiness.checks.map(check => check.key)).toEqual([...MOVE_READINESS_CHECKS]);
    expect(state(readiness)).toEqual({ folder: 'pass', repository: 'pass', same_repository: 'pass', branch: 'pass', clean: 'pass', provider: 'pass' });
    expect(isMoveReadiness(readiness)).toBe(true);
  });
  it('matches when any target remote is the source repository', () => {
    expect(moveReadiness(facts({ target: repo({ remotes: [{ name: 'fork', repository: 'github.com/me/parser' }, { name: 'upstream', repository: 'github.com/orchard/parser' }], branch: { remote: 'upstream', state: 'found' } }) })).ready).toBe(true);
  });
  it('refuses when the Controller gave no answer', () => {
    expect(state(moveReadiness(facts({ target: undefined })))).toMatchObject({ folder: 'fail check_unavailable', repository: 'skipped', same_repository: 'skipped', branch: 'skipped', clean: 'skipped' });
  });
  it('refuses a folder the Controller does not open, and skips what needs it', () => {
    const readiness = moveReadiness(facts({ target: { folder: false } }));
    expect(readiness.ready).toBe(false);
    expect(state(readiness)).toMatchObject({ folder: 'fail folder_unavailable', repository: 'skipped', branch: 'skipped' });
  });
  it('refuses a folder that is not a git repository', () => {
    expect(state(moveReadiness(facts({ target: { folder: true } })))).toMatchObject({ folder: 'pass', repository: 'fail not_a_repository', same_repository: 'skipped' });
  });
  it('refuses another repository, and a repository without remotes', () => {
    expect(state(moveReadiness(facts({ target: repo({ remotes: [{ name: 'origin', repository: 'github.com/orchard/lexer' }] }) })))).toMatchObject({ same_repository: 'fail other_repository', branch: 'skipped' });
    expect(moveReadiness(facts({ target: repo({ remotes: [] }) })).ready).toBe(false);
  });
  it('refuses a branch the target cannot reach, and one it did not reach in time', () => {
    const missing = moveReadiness(facts({ target: repo({ branch: { remote: 'origin', state: 'missing' } }) }));
    expect(missing.checks.find(check => check.key === 'branch')).toEqual({ key: 'branch', state: 'fail', code: 'branch_unreachable', branch: 'move/parser' });
    expect(state(moveReadiness(facts({ target: repo({ branch: { remote: 'origin', state: 'unreachable' } }) })))).toMatchObject({ branch: 'fail branch_unreachable' });
    expect(state(moveReadiness(facts({ target: repo({ branch: { remote: 'origin', state: 'timeout' } }) })))).toMatchObject({ branch: 'fail branch_timeout' });
    expect(state(moveReadiness(facts({ target: repo() })))).toMatchObject({ branch: 'fail branch_unreachable' });
  });
  it('refuses a target without the chosen agent', () => {
    expect(state(moveReadiness(facts({ providerPresent: false })))).toMatchObject({ provider: 'fail provider_missing' });
  });
  it('warns, without refusing, about local changes, an unreadable source and a branch the bot did not name', () => {
    const dirty = moveReadiness(facts({ target: repo({ changes: 3, branch: { remote: 'origin', state: 'found' } }) }));
    expect(dirty.ready).toBe(true);
    expect(dirty.checks.find(check => check.key === 'clean')).toEqual({ key: 'clean', state: 'warn', code: 'local_changes', changes: 3 });
    expect(moveReadiness(facts({ source: undefined }))).toMatchObject({ ready: true });
    expect(state(moveReadiness(facts({ source: [] })))).toMatchObject({ same_repository: 'warn source_unknown', branch: 'pass' });
    expect(state(moveReadiness(facts({ branch: undefined, reported: true })))).toMatchObject({ branch: 'warn branch_unnamed' });
  });
  it('leaves the branch pending before the bot reported, without refusing', () => {
    const before = moveReadiness(facts({ branch: undefined, target: repo() }));
    expect(before.ready).toBe(true);
    expect(state(before)).toMatchObject({ branch: 'pending branch_pending' });
  });
  it('words every code, and gives the reasons of the failed checks only', () => {
    for (const code of MOVE_READINESS_CODES) expect(moveReadinessWords({ key: 'folder', state: 'fail', code, branch: 'move/x', changes: 2 })).not.toBe('Passed.');
    const reason = moveReadinessReason(moveReadiness(facts({ target: repo({ changes: 2, branch: { remote: 'origin', state: 'missing' } }) })));
    expect(reason).toBe('The target computer cannot reach branch move/parser (it may not exist there, or the computer may have no access).');
  });
  it('checks the Controller\'s answer against its schema', () => {
    expect(isFolderRepository(repo({ branch: { remote: 'origin', state: 'timeout' } }))).toBe(true);
    expect(isFolderRepository({ folder: true, repository: { remotes: [{ name: 'origin', url: 'https://t:secret@github.com/x/y' }], changes: 0 } })).toBe(false);
  });
});
