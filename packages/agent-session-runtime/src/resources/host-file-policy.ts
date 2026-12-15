import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, parse, relative, sep } from 'node:path';

/**
 * What of a Host's files a page may ever read: the one policy every local read, ranged read and folder allowance goes through
 * (message-links L14).
 *
 * Contract.
 * - Folders are judged after their symlinks are resolved. A folder that is the filesystem root, the home directory or an ancestor of
 *   it is too broad: it is never used whole as a root and never allowed.
 * - Some places are never served, inside any root and whatever was allowed: the tables below (credential folders and files anywhere,
 *   settings, keyrings, Flatpak app data and browser profiles under the home directory, secret-shaped names), and the private folders of the Host's agent
 *   CLIs and its moved settings homes, which the Host derives from its provider list and environment (`provider-private-folders.ts` in
 *   agent-controller).
 * - A refusal for such a place reads the same whether the file exists or not.
 */
export const NEVER_SHARED_REASON = 'This file is in a place this computer never shares: keys, credentials and settings stay on it.';
/** Why a file inside a folder of the conversation is not read: nothing is at that path. */
export const MISSING_REASON = 'This file is not on this computer: it may have been moved or deleted, or not written yet.';

/** Folder names never served anywhere in a path: keys, cloud and container credentials, password stores, keychains, browser data. */
const NEVER_SHARED_FOLDER_NAMES = new Set(['.ssh', '.aws', '.azure', '.gnupg', '.kube', '.docker', '.gemini', '.agent-remote-control', '.password-store', 'keychains', '.mozilla']);
/** File names never served anywhere. */
const NEVER_SHARED_FILE_NAMES = new Set(['.netrc', '.npmrc', '.pypirc', '.pgpass']);
/**
 * Places under the home directory never served: settings, keyrings, the data of Flatpak apps, and the browser profiles of macOS, Linux and
 * Windows (Chrome, Edge, Firefox, Safari, Chromium, Brave, Vivaldi, Opera, Arc). Linux's Chrome, Edge, Chromium, Vivaldi and Opera
 * profiles are under `.config`; Flatpak browsers keep theirs under `.var/app`.
 */
const NEVER_SHARED_UNDER_HOME = ['.config', '.local/share/keyrings', '.var/app',
  'Library/Application Support/Google', 'Library/Application Support/Microsoft Edge', 'Library/Application Support/Firefox',
  'Library/Application Support/Chromium', 'Library/Application Support/BraveSoftware', 'Library/Application Support/Vivaldi',
  'Library/Application Support/com.operasoftware.Opera', 'Library/Application Support/com.operasoftware.OperaGX',
  'Library/Application Support/Arc', 'Library/Safari', 'Library/Cookies', 'Library/Containers/com.apple.Safari', 'snap/firefox', 'snap/chromium',
  'AppData/Local/Google', 'AppData/Local/Microsoft/Edge', 'AppData/Roaming/Mozilla', 'AppData/Local/Chromium', 'AppData/Local/BraveSoftware',
  'AppData/Local/Vivaldi', 'AppData/Roaming/Opera Software'];
/** Folder name prefixes never served anywhere: Arc on Windows is a packaged app whose folder carries a publisher suffix. */
const NEVER_SHARED_FOLDER_PREFIXES = ['thebrowsercompany.arc_'];
/** Secret-shaped names, each its own rule; any component of a path that matches one withholds all below it. */
const SECRET_NAMES = [/^\.env/i, /\.pem$/i, /\.key$/i, /\.p12$/i, /\.pfx$/i, /^id_/i, /credentials/i];

/** The home directory with its symlinks resolved, the reference for breadth and for the places under it that are never shared. */
export async function canonicalHome(home = homedir()): Promise<string> {
  return realpath(home).catch(() => home);
}

/** A resolved folder that holds far more than one conversation's files: the filesystem root, the home directory or an ancestor of it. */
export function tooBroad(path: string, home: string): boolean {
  if (path === parse(path).root) return true;
  return within(path, home);
}

/**
 * Whether a resolved or requested absolute path is in a place that is never shared. `privateFolders` adds the places the Host's agent
 * CLIs keep their credentials and history in: paths under the home directory, or absolute paths of homes configured elsewhere.
 */
export function neverShared(path: string, home: string, privateFolders: readonly string[] = []): boolean {
  const parts = path.split(/[\\/]/).filter(Boolean);
  const lowerParts = parts.map(part => part.toLowerCase());
  if (lowerParts.some(part => NEVER_SHARED_FOLDER_NAMES.has(part) || NEVER_SHARED_FOLDER_PREFIXES.some(prefix => part.startsWith(prefix)))) return true;
  if (NEVER_SHARED_FILE_NAMES.has(basename(path).toLowerCase())) return true;
  if (parts.some(part => SECRET_NAMES.some(name => name.test(part)))) return true;
  const lower = path.toLowerCase();
  const under = (place: string) => within(isAbsolute(place) ? place.toLowerCase() : join(home, place).toLowerCase(), lower);
  return [...NEVER_SHARED_UNDER_HOME, ...privateFolders].some(under);
}

/** The folders that may serve as roots: each resolved, left out when missing, too broad or never shared. */
export async function usableRoots(roots: readonly string[], home: string, privateFolders: readonly string[] = []): Promise<string[]> {
  const resolved = await Promise.all(roots.filter(root => isAbsolute(root)).map(root => realpath(root).catch(() => undefined)));
  return [...new Set(resolved.filter((root): root is string => root !== undefined && !tooBroad(root, home) && !neverShared(root, home, privateFolders)))];
}

/** Whether `path` is `folder` or inside it. */
export function within(folder: string, path: string): boolean {
  const below = relative(folder, path);
  return below === '' || (below !== '..' && !below.startsWith(`..${sep}`) && !isAbsolute(below));
}
