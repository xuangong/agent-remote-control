/**
 * The folder check of a bot's move (`docs/current/agent-remote/components/bot-migration.md`, M21 to M25): a fixed, read-only answer about one
 * folder of this computer, which the Relay reads on the source and on the target Host (`GET /remote/folder-repository`).
 *
 * Contract.
 * - A folder the execution policy does not allow, or that does not exist, is `{ folder: false }`, and git is not run.
 * - A folder that is not inside a git work tree is `{ folder: true }`.
 * - A repository reports its remotes by name with their normalized repository (`normalizeRemoteUrl`), never a URL, so no credential leaves this
 *   computer, and how many entries `git status --porcelain` lists.
 * - With a branch, `git ls-remote` asks the remotes of the source repositories (every remote when none is named) in turn, with this computer's own
 *   credentials, no prompt, and `MOVE_BRANCH_CHECK_TIMEOUT_MS` each; the first that has the branch answers `found`, else the first remote's answer.
 *   Its output and errors are never passed on.
 * - Nothing is changed: no fetch, no checkout, no clone.
 */
import { execFile } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { FOLDER_REMOTES_LIMIT, MOVE_BRANCH_CHECK_TIMEOUT_MS, normalizeRemoteUrl, type FolderRepository } from '@orchardworks/agent-remote-protocol';
import { allowedWorkspace, type HostExecutionPolicy } from './execution-policy.js';

export type GitAnswer = { ok: true; stdout: string } | { ok: false; timedOut: boolean };
/** Runs git in a folder with a deadline; never throws. */
export type FolderGit = (cwd: string, args: string[], timeoutMs: number) => Promise<GitAnswer>;
export interface FolderRepositoryPorts {
  /** The folder's real path when the Controller opens it, else undefined. */
  open(path: string): Promise<string | undefined>;
  git: FolderGit;
}
export interface FolderRepositoryRequest { path: string; sources: readonly string[]; branch?: string }

/** How long the local git reads (not the remote one) may take. */
const LOCAL_GIT_TIMEOUT_MS = 10_000;
/** A branch name `git ls-remote` reads as a name only. */
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9._/+-]{1,255}$/;

export async function inspectFolderRepository(request: FolderRepositoryRequest, ports: FolderRepositoryPorts): Promise<FolderRepository> {
  if (request.branch !== undefined && !BRANCH.test(request.branch)) throw new Error('The branch name is not one git reads as a name.');
  const folder = await ports.open(request.path).catch(() => undefined);
  if (!folder) return { folder: false };
  const local = (args: string[]) => ports.git(folder, args, LOCAL_GIT_TIMEOUT_MS);
  const inside = await local(['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || inside.stdout.trim() !== 'true') return { folder: true };
  const names = await local(['remote']);
  const remotes: Array<{ name: string; repository: string }> = [];
  for (const name of names.ok ? names.stdout.split('\n').map(line => line.trim()).filter(Boolean).slice(0, FOLDER_REMOTES_LIMIT) : []) {
    const url = await local(['remote', 'get-url', name]);
    // A relative local remote is read from the folder, as git reads it.
    const repository = url.ok ? normalizeRemoteUrl(url.stdout.trim().startsWith('.') ? resolve(folder, url.stdout.trim()) : url.stdout) : undefined;
    if (repository) remotes.push({ name, repository });
  }
  const status = await local(['status', '--porcelain', '--untracked-files=normal']);
  const changes = status.ok ? status.stdout.split('\n').filter(line => line.trim()).length : 0;
  const answer: NonNullable<FolderRepository['repository']> = { remotes, changes };
  if (request.branch) {
    const candidates = request.sources.length ? remotes.filter(remote => request.sources.includes(remote.repository)) : remotes;
    let first: NonNullable<typeof answer.branch> | undefined;
    for (const remote of candidates) {
      const listed = await ports.git(folder, ['ls-remote', '--heads', remote.name, `refs/heads/${request.branch}`], MOVE_BRANCH_CHECK_TIMEOUT_MS);
      const state = listed.ok ? (listed.stdout.trim() ? 'found' : 'missing') : listed.timedOut ? 'timeout' : 'unreachable';
      if (state === 'found') { first = { remote: remote.name, state }; break; }
      first ??= { remote: remote.name, state };
    }
    if (first) answer.branch = first;
  }
  return { folder: true, repository: answer };
}

/** Variables that would point git at another repository, or make it ask a person. */
const REPOSITORY_VARIABLES = /^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|PREFIX|CONFIG|CONFIG_PARAMETERS|CONFIG_COUNT|NAMESPACE|CEILING_DIRECTORIES)$/;

/** The real git: no prompt for credentials or host keys, killed at its deadline; its output stays here. */
export const systemFolderGit: FolderGit = (cwd, args, timeoutMs) => new Promise(resolve => {
  const env: NodeJS.ProcessEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !REPOSITORY_VARIABLES.test(name))),
    GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes' };
  execFile('git', ['-C', cwd, ...args], { timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024, windowsHide: true, env }, (error, stdout) => {
    if (!error) { resolve({ ok: true, stdout }); return; }
    resolve({ ok: false, timedOut: (error as { killed?: boolean }).killed === true });
  });
});

/** Opens a folder as session creation would: through the execution policy when there is one, else any existing directory. */
export function policyFolderOpener(policy?: HostExecutionPolicy): FolderRepositoryPorts['open'] {
  return async path => {
    const folder = policy ? await allowedWorkspace(policy, path) : await realpath(path);
    return (await stat(folder)).isDirectory() ? folder : undefined;
  };
}
