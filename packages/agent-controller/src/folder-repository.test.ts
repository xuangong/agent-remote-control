import { describe, expect, it } from 'vitest';
import { MOVE_BRANCH_CHECK_TIMEOUT_MS } from '@orchardworks/agent-remote-protocol';
import { inspectFolderRepository, type FolderGit, type GitAnswer } from './folder-repository.js';

/** A git stand-in: answers by the command's words; records what it was asked and with which deadline. */
function fakeGit(answers: Record<string, GitAnswer>, asked: Array<{ args: string; timeoutMs: number }> = []): FolderGit {
  return async (_cwd, args, timeoutMs) => {
    const key = args.join(' ');
    asked.push({ args: key, timeoutMs });
    return answers[key] ?? { ok: false, timedOut: false };
  };
}
const out = (stdout: string): GitAnswer => ({ ok: true, stdout });
const repository = (extra: Record<string, GitAnswer> = {}) => ({
  'rev-parse --is-inside-work-tree': out('true\n'),
  'remote': out('origin\nfork\n'),
  'remote get-url origin': out('https://x-access-token:ghp_secret@github.com/orchard/parser.git\n'),
  'remote get-url fork': out('git@github.com:me/parser.git\n'),
  'status --porcelain --untracked-files=normal': out(''),
  ...extra,
});
const open = async (path: string) => path.startsWith('/work') ? path : undefined;

describe('inspectFolderRepository', () => {
  it('answers a folder the Controller does not open without running git', async () => {
    const asked: Array<{ args: string; timeoutMs: number }> = [];
    expect(await inspectFolderRepository({ path: '/etc', sources: [] }, { open, git: fakeGit({}, asked) })).toEqual({ folder: false });
    expect(asked).toEqual([]);
  });
  it('answers a folder that is not a git repository', async () => {
    expect(await inspectFolderRepository({ path: '/work/notes', sources: [] }, { open, git: fakeGit({}) })).toEqual({ folder: true });
  });
  it('reports remotes as normalized repositories, never their URLs or credentials', async () => {
    const answer = await inspectFolderRepository({ path: '/work/parser', sources: [] }, { open, git: fakeGit(repository()) });
    expect(answer).toEqual({ folder: true, repository: { remotes: [{ name: 'origin', repository: 'github.com/orchard/parser' }, { name: 'fork', repository: 'github.com/me/parser' }], changes: 0 } });
    expect(JSON.stringify(answer)).not.toContain('ghp_secret');
  });
  it('counts local changes', async () => {
    const answer = await inspectFolderRepository({ path: '/work/parser', sources: [] }, { open, git: fakeGit(repository({ 'status --porcelain --untracked-files=normal': out(' M a.ts\n?? b.ts\n') })) });
    expect(answer.repository?.changes).toBe(2);
  });
  it('looks for the branch on the remote of the source repository, bounded in time', async () => {
    const asked: Array<{ args: string; timeoutMs: number }> = [];
    const answer = await inspectFolderRepository({ path: '/work/parser', sources: ['github.com/orchard/parser'], branch: 'move/parser' },
      { open, git: fakeGit(repository({ 'ls-remote --heads origin refs/heads/move/parser': out('abc123\trefs/heads/move/parser\n') }), asked) });
    expect(answer.repository?.branch).toEqual({ remote: 'origin', state: 'found' });
    expect(asked.filter(call => call.args.startsWith('ls-remote'))).toEqual([{ args: 'ls-remote --heads origin refs/heads/move/parser', timeoutMs: MOVE_BRANCH_CHECK_TIMEOUT_MS }]);
  });
  it('says a branch the remote does not have is missing', async () => {
    const answer = await inspectFolderRepository({ path: '/work/parser', sources: ['github.com/orchard/parser'], branch: 'move/parser' },
      { open, git: fakeGit(repository({ 'ls-remote --heads origin refs/heads/move/parser': out('') })) });
    expect(answer.repository?.branch).toEqual({ remote: 'origin', state: 'missing' });
  });
  it('says a remote it could not reach is unreachable, and one that did not answer in time timed out', async () => {
    const failed = await inspectFolderRepository({ path: '/work/parser', sources: ['github.com/orchard/parser'], branch: 'move/parser' },
      { open, git: fakeGit(repository({ 'ls-remote --heads origin refs/heads/move/parser': { ok: false, timedOut: false } })) });
    expect(failed.repository?.branch).toEqual({ remote: 'origin', state: 'unreachable' });
    const slow = await inspectFolderRepository({ path: '/work/parser', sources: ['github.com/orchard/parser'], branch: 'move/parser' },
      { open, git: fakeGit(repository({ 'ls-remote --heads origin refs/heads/move/parser': { ok: false, timedOut: true } })) });
    expect(slow.repository?.branch).toEqual({ remote: 'origin', state: 'timeout' });
  });
  it('asks one remote when the source repository is unknown: origin, else the first', async () => {
    const asked: Array<{ args: string; timeoutMs: number }> = [];
    const answer = await inspectFolderRepository({ path: '/work/parser', sources: [], branch: 'move/parser' },
      { open, git: fakeGit(repository({ 'ls-remote --heads origin refs/heads/move/parser': out(''), 'ls-remote --heads fork refs/heads/move/parser': out('abc\trefs/heads/move/parser\n') }), asked) });
    expect(answer.repository?.branch).toEqual({ remote: 'origin', state: 'missing' });
    expect(asked.filter(call => call.args.startsWith('ls-remote')).length).toBe(1);
    const forkOnly = await inspectFolderRepository({ path: '/work/parser', sources: [], branch: 'move/parser' },
      { open, git: fakeGit(repository({ 'remote': out('fork\n'), 'ls-remote --heads fork refs/heads/move/parser': out('abc\trefs/heads/move/parser\n') })) });
    expect(forkOnly.repository?.branch).toEqual({ remote: 'fork', state: 'found' });
  });
  it('does not look for a branch on a remote of another repository', async () => {
    const asked: Array<{ args: string; timeoutMs: number }> = [];
    const answer = await inspectFolderRepository({ path: '/work/parser', sources: ['github.com/orchard/lexer'], branch: 'move/parser' }, { open, git: fakeGit(repository(), asked) });
    expect(answer.repository?.branch).toBeUndefined();
    expect(asked.some(call => call.args.startsWith('ls-remote'))).toBe(false);
  });
  it('refuses a branch name git could read as an option', async () => {
    await expect(inspectFolderRepository({ path: '/work/parser', sources: [], branch: '--upload-pack=touch /tmp/x' }, { open, git: fakeGit(repository()) })).rejects.toThrow('branch');
  });
});
