import { constants, type Stats } from 'node:fs';
import { open, readlink, realpath, stat, type FileHandle } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectMediaType } from './media-type.js';
import { canonicalHome, MISSING_REASON, NEVER_SHARED_REASON, neverShared, tooBroad, usableRoots, within } from './host-file-policy.js';

import type { AgentResourceReadResult } from '@orchardworks/agent-provider-sdk';
import { RESOURCE_RANGE_MAX_BYTES, RESOURCE_RANGE_MAX_FILE_BYTES, type ResourceRangeState } from '@orchardworks/agent-remote-protocol';

export const DEFAULT_MAX_LOCAL_RESOURCE_BYTES = 4 * 1024 * 1024;

export const DEFAULT_MAX_LOCAL_TEXT_BYTES = 1024 * 1024;

export interface LocalFileResourceReader {
  read(locator: string, sourceLocator?: string): Promise<AgentResourceReadResult>;
  /**
   * Reads part of an audio or video file, at most `RESOURCE_RANGE_MAX_BYTES` from `offset`, of a file of at most
   * `RESOURCE_RANGE_MAX_FILE_BYTES`. The file is authorized as `read` authorizes it, and its type is read from its first bytes.
   */
  readRange(locator: string, sourceLocator: string | undefined, offset: number, length: number): Promise<ResourceRangeState>;
  /**
   * The folder the owner may allow for the regular file a locator names, with symlinks resolved, or why it may not be allowed: a folder
   * too broad, or a place never shared (`host-file-policy.ts`).
   */
  allowableFolder(locator: string, sourceLocator: string | undefined): Promise<{ folder: string } | { refusal: string }>;
}

/** Enough of a file's head to recognise its container. */
const SIGNATURE_BYTES = 64;

export interface LocalFileResourceReaderOptions {
  /** The session's own folders; the first is where a relative path without a source document starts. */
  roots: readonly string[];
  /**
   * The other folders of the conversation, read again for every request because they change while it runs (its sub-sessions'
   * working directories, their git worktrees, the Host's workspaces, the folders the owner allowed). One that no longer exists is left out.
   */
  conversationRoots?: () => Promise<readonly string[]>;
  maxBytes?: number;
  /** The home directory the policy measures breadth and never-shared places by; the user's own by default. */
  home?: string;
  /** The private folders of the Host's agent CLIs, never served (`host-file-policy.ts`). */
  privateFolders?: readonly string[];
  /** Runs between the check of a path and its open: a seam for tests of a path that changes there. */
  beforeOpen?: (path: string) => Promise<void> | void;
}

/** How many folders a refusal names before it says how many more there are. */
const NAMED_ROOTS = 6;

type Refusal = { status: 'unavailable'; reason: string; code?: 'outside_conversation' | 'never_shared' | 'missing' };
type Opened = { handle: FileHandle; opened: Stats };

/**
 * Reads the Host files a conversation may show (message-links L6, L12 to L14). Every read goes through `check`, which applies the
 * policy of `host-file-policy.ts` to the requested and to the resolved path and requires a usable root, and then `openChecked`,
 * which opens without following a last symlink and reads only when the open file is the one that was checked.
 */
export async function createLocalFileResourceReader(
  options: LocalFileResourceReaderOptions,
): Promise<LocalFileResourceReader> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_LOCAL_RESOURCE_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError('Local resource byte limit must be positive.');
  const own = [...new Set(await Promise.all(options.roots.map((root) => realpath(root))))];
  if (own.length === 0) throw new Error('At least one local resource root is required.');
  const home = await canonicalHome(options.home);
  const privateFolders = options.privateFolders ?? [];
  const hidden = (path: string) => neverShared(path, home, privateFolders);
  const currentRoots = async (): Promise<string[]> => {
    let listed: readonly string[] = [];
    try { listed = await options.conversationRoots?.() ?? []; } catch { /* The session's own folders still apply. */ }
    return usableRoots([...own, ...listed], home, privateFolders);
  };

  /** The one check of every read: the resolved file, or why it is refused. */
  async function check(locator: string, sourceLocator: string | undefined): Promise<{ canonical: string } | Refusal> {
    const candidate = localPath(locator, sourceLocator, own);
    if (!candidate) return { status: 'unavailable', reason: 'Local resource locator is not permitted.' };
    if (hidden(candidate)) return { status: 'unavailable', reason: NEVER_SHARED_REASON, code: 'never_shared' };
    const allowed = await currentRoots();
    let canonical: string;
    try {
      canonical = await realpath(candidate);
    } catch {
      // Outside every root, a missing file is refused as an existing one is, so a refusal says nothing of what is there.
      return allowed.some(root => within(root, candidate)) ? { status: 'unavailable', reason: MISSING_REASON, code: 'missing' } : outside(allowed);
    }
    if (hidden(canonical)) return { status: 'unavailable', reason: NEVER_SHARED_REASON, code: 'never_shared' };
    if (!allowed.some(root => within(root, canonical))) return outside(allowed);
    return { canonical };
  }

  /** Opens the checked file, or refuses when what opened is not the file that was checked. */
  async function openChecked(canonical: string): Promise<Opened | Refusal> {
    await options.beforeOpen?.(canonical);
    let handle: FileHandle;
    try {
      handle = await open(canonical, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
    } catch {
      return { status: 'unavailable', reason: 'Local resource could not be read.' };
    }
    try {
      const opened = await handle.stat();
      if (await sameFile(canonical, opened, handle.fd)) return { handle, opened };
    } catch { /* Refused below. */ }
    await handle.close().catch(() => undefined);
    return { status: 'unavailable', reason: 'Local resource changed while it was opened.' };
  }

  return {
    async read(locator, sourceLocator) {
      const checked = await check(locator, sourceLocator);
      if ('status' in checked) return checked;
      const opening = await openChecked(checked.canonical);
      if ('status' in opening) return opening;
      const { handle, opened } = opening;
      try {
        if (!opened.isFile()) return unavailable('Local resource is not a regular file.');
        if (opened.size === 0) return unavailable('Local resource is empty.');
        if (opened.size > maxBytes) return unavailable('Local resource exceeds the configured byte limit.');
        const buffer = new Uint8Array(maxBytes + 1);
        let length = 0;
        while (length <= maxBytes) {
          const result = await handle.read(buffer, length, buffer.byteLength - length, null);
          if (result.bytesRead === 0) break;
          length += result.bytesRead;
        }
        if (length !== opened.size || length > maxBytes) {
          return unavailable('Local resource changed while it was read.');
        }
        const bytes = buffer.slice(0, length);
        const mediaType = detectMediaType(bytes);
        const image = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(mediaType);
        const media = mediaType.startsWith('audio/') || mediaType.startsWith('video/');
        if (!image && !media) {
          if (!['text/plain', 'text/html', 'image/svg+xml', 'application/json'].includes(mediaType) || bytes.includes(0)) {
            return unavailable('Local resource is not a supported image, audio, video or UTF-8 text file.');
          }
          if (bytes.byteLength > DEFAULT_MAX_LOCAL_TEXT_BYTES) return unavailable('Text preview exceeds the 1 MiB limit.');
        }
        return { status: 'available', bytes, mediaType };
      } catch {
        return unavailable('Local resource could not be read.');
      } finally {
        await handle.close().catch(() => undefined);
      }
    },

    async allowableFolder(locator, sourceLocator) {
      const candidate = localPath(locator, sourceLocator, own);
      if (!candidate || hidden(candidate)) return { refusal: NEVER_SHARED_REASON };
      let folder: string;
      try {
        const canonical = await realpath(candidate);
        if (hidden(canonical) || !(await stat(canonical)).isFile()) return { refusal: NEVER_SHARED_REASON };
        folder = dirname(canonical);
      } catch {
        return { refusal: 'Only the folder of an existing file can be allowed.' };
      }
      if (tooBroad(folder, home)) return { refusal: 'This folder holds far more than one conversation\'s files, so it cannot be allowed. Ask the agent to put the file in a folder of its own.' };
      return { folder };
    },

    async readRange(locator, sourceLocator, offset, length) {
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1 || length > RESOURCE_RANGE_MAX_BYTES) {
        return { status: 'unavailable', reason: 'Local resource range is not permitted.' };
      }
      const checked = await check(locator, sourceLocator);
      if ('status' in checked) return checked;
      const opening = await openChecked(checked.canonical);
      if ('status' in opening) return opening;
      const { handle, opened } = opening;
      try {
        if (!opened.isFile()) return { status: 'unavailable', reason: 'Local resource is not a regular file.' };
        if (opened.size === 0) return { status: 'unavailable', reason: 'Local resource is empty.' };
        if (opened.size > RESOURCE_RANGE_MAX_FILE_BYTES) return { status: 'unavailable', reason: 'Local media exceeds the 512 MiB limit.', code: 'too_large' };
        const head = new Uint8Array(Math.min(SIGNATURE_BYTES, opened.size));
        await readAt(handle, head, 0);
        const mediaType = detectMediaType(head);
        if (!mediaType.startsWith('audio/') && !mediaType.startsWith('video/')) return { status: 'unavailable', reason: 'Local resource is not audio or video.', code: 'not_media' };
        const part = new Uint8Array(Math.max(0, Math.min(length, opened.size - offset)));
        if (part.byteLength) await readAt(handle, part, offset);
        return { status: 'available', mediaType, byteLength: opened.size, version: `${opened.size}:${opened.mtimeMs}:${opened.ino}`,
          offset, contentBase64: Buffer.from(part).toString('base64') };
      } catch {
        return { status: 'unavailable', reason: 'Local resource could not be read.' };
      } finally {
        await handle.close().catch(() => undefined);
      }
    },
  };
}

/**
 * Whether the open file is the file at `canonical` now: on Linux the kernel names the open file's path; everywhere the path resolves
 * to itself before and after its identity is read, and that identity is the open file's. A folder swapped for a symlink between the
 * check and the open is caught either way.
 */
async function sameFile(canonical: string, opened: Stats, fd: number): Promise<boolean> {
  if (process.platform === 'linux') {
    const named = await readlink(`/proc/self/fd/${fd}`).catch(() => undefined);
    if (named !== undefined && named !== canonical) return false;
  }
  if (await realpath(canonical) !== canonical) return false;
  const current = await stat(canonical);
  if (await realpath(canonical) !== canonical) return false;
  return current.dev === opened.dev && current.ino === opened.ino;
}

/** Fills `buffer` from `position`, or throws when the file ends first. */
async function readAt(handle: { read(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }> }, buffer: Uint8Array, position: number): Promise<void> {
  let filled = 0;
  while (filled < buffer.byteLength) {
    const { bytesRead } = await handle.read(buffer, filled, buffer.byteLength - filled, position + filled);
    if (bytesRead === 0) throw new Error('Local resource changed while it was read.');
    filled += bytesRead;
  }
}

function localPath(locator: string, sourceLocator: string | undefined, roots: readonly string[]): string | undefined {
  if (!locator || locator.includes('\0') || locator.startsWith('//')) return undefined;
  let path: string;
  try {
    path = locator.startsWith('file:') ? fileURLToPath(new URL(locator)) : decodeURI(locator);
  } catch {
    return undefined;
  }
  if (path.includes('\0')) return undefined;
  if (/^[a-z][a-z\d+.-]*:/i.test(path)) return undefined;
  if (isAbsolute(path)) return resolve(path);

  const sourcePath = sourceLocator ? localSourcePath(sourceLocator) : undefined;
  if (sourceLocator && !sourcePath) return undefined;
  const base = sourcePath ? dirname(sourcePath) : roots[0]!;
  return resolve(base, path);
}

function localSourcePath(locator: string): string | undefined {
  try {
    if (locator.startsWith('file:')) return fileURLToPath(new URL(locator));
  } catch {
    return undefined;
  }
  return isAbsolute(locator) ? locator : undefined;
}


/** Names the folders a conversation may open files in, so the person sees why a file is refused. */
function outside(roots: readonly string[]): Refusal {
  return { status: 'unavailable', reason: outsideReason(roots), code: 'outside_conversation' };
}

function outsideReason(roots: readonly string[]): string {
  const named = roots.slice(0, NAMED_ROOTS).join(', ');
  const more = roots.length > NAMED_ROOTS ? ` and ${roots.length - NAMED_ROOTS} more` : '';
  return `This file is outside the folders of this conversation on this computer: ${named}${more}. `
    + 'They are the working directories of its sessions, sub-sessions and subagents, the git worktrees of their repositories and the computer\'s workspaces.';
}

function unavailable(reason: string): AgentResourceReadResult {
  return { status: 'unavailable', reason };
}
