import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectMediaType } from './media-type.js';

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
}

/** Enough of a file's head to recognise its container. */
const SIGNATURE_BYTES = 64;

export interface LocalFileResourceReaderOptions {
  roots: readonly string[];
  maxBytes?: number;
}

export async function createLocalFileResourceReader(
  options: LocalFileResourceReaderOptions,
): Promise<LocalFileResourceReader> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_LOCAL_RESOURCE_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError('Local resource byte limit must be positive.');
  const roots = [...new Set(await Promise.all(options.roots.map((root) => realpath(root))))];
  if (roots.length === 0) throw new Error('At least one local resource root is required.');

  return {
    async read(locator, sourceLocator) {
      const candidate = localPath(locator, sourceLocator, roots);
      if (!candidate) return unavailable('Local resource locator is not permitted.');
      let canonical: string;
      try {
        canonical = await realpath(candidate);
      } catch {
        return unavailable('Local resource does not exist.');
      }
      if (!roots.some((root) => contains(root, canonical))) {
        return unavailable('Local resource is outside the authorized roots.');
      }

      let handle;
      try {
        const expected = await stat(canonical);
        if (!expected.isFile()) return unavailable('Local resource is not a regular file.');
        handle = await open(canonical, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
        const opened = await handle.stat();
        if (!opened.isFile()) return unavailable('Local resource is not a regular file.');
        if (opened.dev !== expected.dev || opened.ino !== expected.ino) return unavailable('Local resource changed while it was opened.');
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
        await handle?.close().catch(() => undefined);
      }
    },

    async readRange(locator, sourceLocator, offset, length) {
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1 || length > RESOURCE_RANGE_MAX_BYTES) {
        return { status: 'unavailable', reason: 'Local resource range is not permitted.' };
      }
      const candidate = localPath(locator, sourceLocator, roots);
      if (!candidate) return { status: 'unavailable', reason: 'Local resource locator is not permitted.' };
      let canonical: string;
      try {
        canonical = await realpath(candidate);
      } catch {
        return { status: 'unavailable', reason: 'Local resource does not exist.' };
      }
      if (!roots.some((root) => contains(root, canonical))) return { status: 'unavailable', reason: 'Local resource is outside the authorized roots.' };
      let handle;
      try {
        handle = await open(canonical, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
        const opened = await handle.stat();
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
        await handle?.close().catch(() => undefined);
      }
    },
  };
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
  if (isAbsolute(path)) return path;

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

function contains(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === '' || (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

function unavailable(reason: string): AgentResourceReadResult {
  return { status: 'unavailable', reason };
}
