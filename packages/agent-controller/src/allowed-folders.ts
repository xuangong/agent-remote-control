import { randomUUID } from 'node:crypto';
import { open, readFile, realpath, rename, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { AgentOperationRejectedError } from '@orchardworks/agent-provider-sdk';
import { tooBroad } from './conversation-file-roots.js';

/**
 * The folders the Host owner allowed on this Host, where the files of every conversation open besides its own folders (message-links L13).
 *
 * Contract.
 * - `allow` takes an existing directory, resolved through its symlinks, and refuses one too broad to allow (the filesystem root, the home
 *   directory or an ancestor of it) with an error the viewer shows. Allowing a folder twice keeps it once; at most `ALLOWED_FOLDERS_LIMIT`
 *   are kept, the oldest given up first.
 * - With a file, the list is kept there across restarts, written whole and atomically; an unreadable file reads as an empty list.
 */
export const ALLOWED_FOLDERS_LIMIT = 100;

/** A folder that cannot be allowed; the page shows its message where the file would be. */
export class AllowedFolderError extends AgentOperationRejectedError {
  constructor(message: string) { super('folder_not_allowed', message); }
}

export class AllowedFolders {
  private folders: Promise<string[]>;
  private writing: Promise<unknown> = Promise.resolve();

  constructor(private readonly file?: string, private readonly home = homedir()) {
    this.folders = file ? readFile(file, 'utf8').then(text => {
      const parsed: unknown = JSON.parse(text);
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string' && isAbsolute(item)).slice(-ALLOWED_FOLDERS_LIMIT) : [];
    }).catch(() => []) : Promise.resolve([]);
  }

  async list(): Promise<readonly string[]> {
    return [...await this.folders];
  }

  async allow(folder: string): Promise<void> {
    if (!isAbsolute(folder)) throw new AllowedFolderError('Only an absolute folder can be allowed.');
    let canonical: string;
    try {
      canonical = await realpath(folder);
      if (!(await stat(canonical)).isDirectory()) throw new Error();
    } catch { throw new AllowedFolderError('The folder does not exist on this computer.'); }
    if (tooBroad(canonical, resolve(this.home))) throw new AllowedFolderError('This folder holds far more than one conversation\'s files, so it cannot be allowed: open a folder inside it.');
    const current = await this.folders;
    if (current.includes(canonical)) return;
    const next = [...current, canonical].slice(-ALLOWED_FOLDERS_LIMIT);
    this.folders = Promise.resolve(next);
    if (this.file) await this.save(this.file, next);
  }

  private async save(file: string, folders: readonly string[]): Promise<void> {
    const pending = this.writing.then(async () => {
      const temp = join(dirname(file), `${randomUUID()}.tmp`), handle = await open(temp, 'wx', 0o600);
      try { await handle.writeFile(JSON.stringify(folders)); await handle.sync(); } finally { await handle.close(); }
      await rename(temp, file);
    });
    this.writing = pending.catch(() => undefined);
    await pending;
  }
}
