import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moveReadiness, normalizeRemoteUrl } from '@orchardworks/agent-remote-protocol';
import { inspectFolderRepository, policyFolderOpener, systemFolderGit } from './folder-repository.js';

// Real git repositories in a temporary folder: a bare origin, the bot's clone with its pushed branch, a clone of the same origin on the
// "target", a repository of another origin, and a plain folder.
let root: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' } });
beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'arc-folder-repository-')));
  for (const name of ['origin.git', 'other.git']) { await mkdir(join(root, name)); git(join(root, name), 'init', '--bare', '-q'); }
  await mkdir(join(root, 'source')); git(join(root, 'source'), 'init', '-q'); git(join(root, 'source'), 'remote', 'add', 'origin', join(root, 'origin.git'));
  await writeFile(join(root, 'source', 'a.txt'), 'a'); git(join(root, 'source'), 'add', '.'); git(join(root, 'source'), 'commit', '-qm', 'a');
  git(join(root, 'source'), 'push', '-q', 'origin', 'HEAD:refs/heads/main', 'HEAD:refs/heads/move/parser');
  git(root, 'clone', '-q', join(root, 'origin.git'), 'target');
  await mkdir(join(root, 'stranger')); git(join(root, 'stranger'), 'init', '-q'); git(join(root, 'stranger'), 'remote', 'add', 'origin', join(root, 'other.git'));
  await mkdir(join(root, 'plain'));
});
afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }); });

describe('the folder check against real git', () => {
  const ports = () => ({ open: policyFolderOpener({ allowedWorkspaceRoots: [root], lockPermissions: false } as never), git: systemFolderGit });
  it('passes a clone of the same repository that reaches the pushed branch', async () => {
    const source = await inspectFolderRepository({ path: join(root, 'source'), sources: [] }, ports());
    const sources = source.repository!.remotes.map(remote => remote.repository);
    expect(sources).toEqual([normalizeRemoteUrl(join(root, 'origin.git'))]);
    const target = await inspectFolderRepository({ path: join(root, 'target'), sources, branch: 'move/parser' }, ports());
    expect(target).toEqual({ folder: true, repository: { remotes: [{ name: 'origin', repository: sources[0] }], changes: 0, branch: { remote: 'origin', state: 'found' } } });
    expect(moveReadiness({ target, source: sources, branch: 'move/parser', providerPresent: true }).ready).toBe(true);
  });
  it('refuses a branch the origin does not have, and warns about local changes', async () => {
    await writeFile(join(root, 'target', 'scratch.txt'), 'local');
    const sources = [normalizeRemoteUrl(join(root, 'origin.git'))!];
    const target = await inspectFolderRepository({ path: join(root, 'target'), sources, branch: 'move/absent' }, ports());
    expect(target.repository).toMatchObject({ changes: 1, branch: { remote: 'origin', state: 'missing' } });
    const readiness = moveReadiness({ target, source: sources, branch: 'move/absent', providerPresent: true });
    expect(readiness.checks.filter(check => check.state !== 'pass').map(check => `${check.key} ${check.state} ${check.code}`)).toEqual(['branch fail branch_unreachable', 'clean warn local_changes']);
    await rm(join(root, 'target', 'scratch.txt'));
  });
  it('refuses a folder that is not a git repository, and a repository of another origin', async () => {
    const sources = [normalizeRemoteUrl(join(root, 'origin.git'))!];
    expect(await inspectFolderRepository({ path: join(root, 'plain'), sources, branch: 'move/parser' }, ports())).toEqual({ folder: true });
    const stranger = await inspectFolderRepository({ path: join(root, 'stranger'), sources, branch: 'move/parser' }, ports());
    expect(moveReadiness({ target: stranger, source: sources, branch: 'move/parser', providerPresent: true }).checks.find(check => check.key === 'same_repository')).toMatchObject({ state: 'fail', code: 'other_repository' });
  });
  it('refuses a folder outside the allowed roots, and one that does not exist', async () => {
    expect(await inspectFolderRepository({ path: tmpdir(), sources: [] }, ports())).toEqual({ folder: false });
    expect(await inspectFolderRepository({ path: join(root, 'missing'), sources: [] }, ports())).toEqual({ folder: false });
  });
  it('answers unreachable for a remote that does not exist, and never passes its error on', async () => {
    git(join(root, 'stranger'), 'remote', 'set-url', 'origin', join(root, 'gone.git'));
    const answer = await inspectFolderRepository({ path: join(root, 'stranger'), sources: [], branch: 'main' }, ports());
    expect(answer.repository?.branch).toEqual({ remote: 'origin', state: 'unreachable' });
  });
});
