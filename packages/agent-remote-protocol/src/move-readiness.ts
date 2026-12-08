/**
 * Whether a bot's target folder is ready for a move (`docs/current/agent-remote/components/bot-migration.md`, M21 to M25).
 *
 * The target is never cloned: the target Host may not have access to the repository. Instead the target's Controller answers a fixed, read-only
 * question about the folder (`FolderRepository`), the source's Controller answers the same question about the bot's current folder, and this
 * module turns both answers into the checklist the Relay, the bot and the move dialog read (`moveReadiness`). A failed check refuses the move; a
 * warning is shown and does not; a pending check (the branch before the bot pushed it) waits for the final check after the bot reports ready.
 *
 * Remote URLs are compared after `normalizeRemoteUrl`: the https, ssh and scp forms of the same host, owner and repository are equal, and
 * credentials never survive normalization.
 */
import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';

const object = { additionalProperties: false } as const;
const text = (maxLength: number) => Type.String({ minLength: 1, maxLength });

/** How long the target's Controller waits for `git ls-remote` before it answers that the branch check timed out. */
export const MOVE_BRANCH_CHECK_TIMEOUT_MS = 15_000;
/** At most this many remotes of a folder are reported and compared. */
export const FOLDER_REMOTES_LIMIT = 20;

/** The repository a remote URL names, as `host/owner/repo` (or the path of a local repository), lower case, without scheme, user, port, credentials or `.git`. */
export function normalizeRemoteUrl(url: string): string | undefined {
  const raw = url.trim();
  if (!raw) return undefined;
  let host = '', path: string;
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(.+)$/.exec(raw);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    let parsed: URL;
    try { parsed = new URL(raw); } catch { return undefined; }
    if (parsed.protocol === 'file:') path = decodeURIComponent(parsed.pathname);
    else { host = parsed.hostname; path = decodeURIComponent(parsed.pathname); }
  } else if (scp && !/^[a-z]:[\\/]/i.test(raw)) { host = scp[1]!; path = scp[2]!; }
  else path = raw;
  path = path.replace(/\\/g, '/').replace(/\/+$/, '').replace(/\.git$/i, '').replace(/\/+$/, '');
  if (host) path = path.replace(/^\/+/, '').replace(/^~[^/]*\//, '');
  const result = host ? `${host}/${path}` : path;
  return result && result !== '/' ? result.toLowerCase() : undefined;
}

/** What a Controller answers about a folder: whether it may open it, and, for a git repository, its remotes, its local changes and the branch. */
export const FolderRepository = Type.Object({
  /** The folder exists and the Controller's execution policy allows it. */
  folder: Type.Boolean(),
  repository: Type.Optional(Type.Object({
    /** Each remote by name with its normalized repository (`normalizeRemoteUrl`); never its URL. */
    remotes: Type.Array(Type.Object({ name: text(256), repository: text(4096) }, object), { maxItems: FOLDER_REMOTES_LIMIT }),
    /** Entries `git status --porcelain` lists: changed, staged and untracked files. */
    changes: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    /** The asked branch on the remote of the same repository, read with this computer's own credentials. */
    branch: Type.Optional(Type.Object({ remote: text(256), state: Type.Union([Type.Literal('found'), Type.Literal('missing'), Type.Literal('unreachable'), Type.Literal('timeout')]) }, object)),
  }, object)),
}, object);
export type FolderRepository = Static<typeof FolderRepository>;
export const isFolderRepository = (value: unknown): value is FolderRepository => Value.Check(FolderRepository, value);

/** The checks, in the order they are listed. */
export const MOVE_READINESS_CHECKS = ['folder', 'repository', 'same_repository', 'branch', 'clean', 'provider'] as const;
export type MoveReadinessCheckKey = typeof MOVE_READINESS_CHECKS[number];
/** Why a check did not pass; the page words each code in the reader's language. */
export const MOVE_READINESS_CODES = ['check_unavailable', 'folder_unavailable', 'not_a_repository', 'other_repository', 'source_unknown', 'branch_unreachable', 'branch_timeout',
  'branch_pending', 'branch_unnamed', 'local_changes', 'provider_missing'] as const;
export type MoveReadinessCode = typeof MOVE_READINESS_CODES[number];
/** `fail` refuses the move; `warn` is said and does not; `pending` waits for the final check; `skipped` follows a failed check it needs. */
export const MoveReadinessCheck = Type.Object({
  key: Type.Union(MOVE_READINESS_CHECKS.map(value => Type.Literal(value))),
  state: Type.Union([Type.Literal('pass'), Type.Literal('fail'), Type.Literal('warn'), Type.Literal('pending'), Type.Literal('skipped')]),
  code: Type.Optional(Type.Union(MOVE_READINESS_CODES.map(value => Type.Literal(value)))),
  /** The branch checked, or how many local changes the folder has. */
  branch: Type.Optional(text(256)),
  changes: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
}, object);
export type MoveReadinessCheck = Static<typeof MoveReadinessCheck>;
export const MoveReadiness = Type.Object({ ready: Type.Boolean(), checks: Type.Array(MoveReadinessCheck, { maxItems: MOVE_READINESS_CHECKS.length }) }, object);
export type MoveReadiness = Static<typeof MoveReadiness>;
export const isMoveReadiness = (value: unknown): value is MoveReadiness => Value.Check(MoveReadiness, value);

export interface MoveReadinessFacts {
  /** The target Controller's answer; undefined when it gave none (offline, or a Controller without the check). */
  target: FolderRepository | undefined;
  /** The repositories of the source folder's remotes; undefined when the source could not be read. */
  source: readonly string[] | undefined;
  /** The branch the bot pushed; undefined before it reported ready. */
  branch?: string;
  /** Whether the bot reported its checkpoint, so a missing branch is final rather than pending. */
  reported?: boolean;
  /** The target offers the chosen agent (`moveRefusal`'s `providerPresent`). */
  providerPresent: boolean;
}

/** The checklist from the two answers. Ready when no check failed. */
export function moveReadiness(facts: MoveReadinessFacts): MoveReadiness {
  const checks: MoveReadinessCheck[] = [];
  const add = (key: MoveReadinessCheckKey, state: MoveReadinessCheck['state'], code?: MoveReadinessCode, extra: Partial<MoveReadinessCheck> = {}) => checks.push({ key, state, ...(code ? { code } : {}), ...extra });
  const target = facts.target, repository = target?.repository;
  if (!target) add('folder', 'fail', 'check_unavailable');
  else if (!target.folder) add('folder', 'fail', 'folder_unavailable');
  else add('folder', 'pass');
  const folderOk = !!target?.folder;
  if (!folderOk) add('repository', 'skipped');
  else if (!repository) add('repository', 'fail', 'not_a_repository');
  else add('repository', 'pass');
  let same = false;
  if (!repository) add('same_repository', 'skipped');
  else if (!facts.source?.length) { same = true; add('same_repository', 'warn', 'source_unknown'); }
  else if (repository.remotes.some(remote => facts.source!.includes(remote.repository))) { same = true; add('same_repository', 'pass'); }
  else add('same_repository', 'fail', 'other_repository');
  const branch = facts.branch ? { branch: facts.branch } : {};
  if (!repository || !same) add('branch', 'skipped', undefined, branch);
  else if (!facts.branch) add('branch', facts.reported ? 'warn' : 'pending', facts.reported ? 'branch_unnamed' : 'branch_pending');
  else if (repository.branch?.state === 'found') add('branch', 'pass', undefined, branch);
  else add('branch', 'fail', repository.branch?.state === 'timeout' ? 'branch_timeout' : 'branch_unreachable', branch);
  if (!repository) add('clean', 'skipped');
  else if (repository.changes > 0) add('clean', 'warn', 'local_changes', { changes: repository.changes });
  else add('clean', 'pass');
  add('provider', facts.providerPresent ? 'pass' : 'fail', facts.providerPresent ? undefined : 'provider_missing');
  return { ready: checks.every(check => check.state !== 'fail'), checks };
}

/** The Relay's English for a check that did not pass, for the bot and for a page that does not know the code. */
export function moveReadinessWords(check: MoveReadinessCheck): string {
  const branch = check.branch ?? 'the branch';
  switch (check.code) {
    case 'check_unavailable': return 'The target computer did not answer the folder check; it may be offline or need a Controller update.';
    case 'folder_unavailable': return 'The folder does not exist on the target computer, or its Controller does not allow it.';
    case 'not_a_repository': return 'The folder on the target computer is not a git repository.';
    case 'other_repository': return 'The target folder is not the same repository as the source folder: none of its remotes matches.';
    case 'source_unknown': return 'The source folder\'s repository could not be read, so the target\'s remotes were not compared with it.';
    case 'branch_unreachable': return `The target computer cannot reach branch ${branch} (it may not exist there, or the computer may have no access).`;
    case 'branch_timeout': return `The target computer did not reach branch ${branch} in time.`;
    case 'branch_pending': return 'The branch is checked once the bot reports it pushed one.';
    case 'branch_unnamed': return 'The bot named no branch; the folder is used as it is.';
    case 'local_changes': return `The target folder has ${check.changes ?? 'some'} local change${check.changes === 1 ? '' : 's'}; the bot will see them there.`;
    case 'provider_missing': return 'The target computer does not offer the chosen agent.';
    default: return 'Passed.';
  }
}

/** The reasons of the failed checks, one sentence each, for a refusal. */
export function moveReadinessReason(readiness: MoveReadiness): string {
  return readiness.checks.filter(check => check.state === 'fail').map(moveReadinessWords).join(' ');
}
