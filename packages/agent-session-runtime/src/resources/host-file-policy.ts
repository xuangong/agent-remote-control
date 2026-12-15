import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, parse, relative, sep } from 'node:path';

/**
 * What of a Host's files a page may ever read: the one policy every local read, ranged read and folder allowance goes through
 * (message-links L14).
 *
 * Contract.
 * - Folders are judged after their symlinks are resolved. A folder that is the filesystem root, the home directory or an ancestor of
 *   it is too broad: it is never used whole as a root and never allowed.
 * - Some places are never served, inside any root and whatever was allowed: credential and settings folders (`.ssh`, `.aws`, `.gnupg`,
 *   `.kube`, `.docker`, `.claude`, `.codex`, `.agent-remote-control`, `.password-store`, keychains, anywhere in a path; `.config` and
 *   `.local/share/keyrings` under the home directory), credential files (`.netrc`, `.npmrc`, `.pypirc`, `.git-credentials`, `.pgpass`),
 *   and secret-shaped names (`.env*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_*`, anything with `credentials` in its name; a folder of such a name withholds all it holds).
 * - A refusal for such a place reads the same whether the file exists or not.
 */
export const NEVER_SHARED_REASON = 'This file is in a place this computer never shares: keys, credentials and settings stay on it.';

const DENIED_FOLDERS = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.docker', '.claude', '.codex', '.agent-remote-control', '.password-store', 'keychains']);
const DENIED_FILES = new Set(['.netrc', '.npmrc', '.pypirc', '.git-credentials', '.pgpass']);
const DENIED_UNDER_HOME = [['.config'], ['.local', 'share', 'keyrings']];
const SECRET_NAME = /^\.env|\.(?:pem|key|p12|pfx)$|^id_|credentials/i;

/** The home directory with its symlinks resolved, the reference for breadth and for the places under it that are never shared. */
export async function canonicalHome(home = homedir()): Promise<string> {
  return realpath(home).catch(() => home);
}

/** A resolved folder that holds far more than one conversation's files: the filesystem root, the home directory or an ancestor of it. */
export function tooBroad(path: string, home: string): boolean {
  if (path === parse(path).root) return true;
  return within(path, home);
}

/** Whether a resolved or requested absolute path is in a place that is never shared. */
export function neverShared(path: string, home: string): boolean {
  const parts = path.split(sep).filter(Boolean);
  if (parts.some(part => DENIED_FOLDERS.has(part.toLowerCase()))) return true;
  if (DENIED_FILES.has(basename(path).toLowerCase())) return true;
  if (parts.some(part => SECRET_NAME.test(part))) return true;
  if (within(home, path)) {
    const below = relative(home, path).split(sep);
    if (DENIED_UNDER_HOME.some(prefix => prefix.every((part, index) => below[index]?.toLowerCase() === part))) return true;
  }
  return false;
}

/** The folders that may serve as roots: each resolved, left out when missing, too broad or never shared. */
export async function usableRoots(roots: readonly string[], home: string): Promise<string[]> {
  const resolved = await Promise.all(roots.filter(root => isAbsolute(root)).map(root => realpath(root).catch(() => undefined)));
  return [...new Set(resolved.filter((root): root is string => root !== undefined && !tooBroad(root, home) && !neverShared(root, home)))];
}

/** Whether `path` is `folder` or inside it. */
export function within(folder: string, path: string): boolean {
  const below = relative(folder, path);
  return below === '' || (below !== '..' && !below.startsWith(`..${sep}`) && !isAbsolute(below));
}
