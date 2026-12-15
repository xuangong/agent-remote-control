import { randomUUID } from 'node:crypto';
import { open, readFile, realpath, rename, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { AgentOperationRejectedError } from '@orchardworks/agent-provider-sdk';
import { canonicalHome, NEVER_SHARED_REASON, neverShared, tooBroad } from '@orchardworks/agent-session-runtime';

/**
 * The folders the Host owner allowed for one conversation on this Host, where its files open besides its own folders (message-links L13).
 *
 * Contract.
 * - A conversation is named by its session (`providerId`, `nativeSessionId`); a folder allowed in it opens in no other conversation.
 * - `allow` takes an existing directory, resolved through its symlinks, and refuses one the Host's file policy never uses
 *   (`host-file-policy.ts`: the filesystem root, the home directory or an ancestor of it, or a place never shared) with an error the
 *   viewer shows. A folder allowed twice is kept once; a conversation keeps at most `ALLOWED_FOLDERS_LIMIT`, the oldest given up first,
 *   and the Host at most `ALLOWED_CONVERSATIONS_LIMIT` conversations, the least recently changed given up first.
 * - With a file, the folders are kept there across restarts, written whole and atomically; an unreadable file reads as none.
 */
export const ALLOWED_FOLDERS_LIMIT = 20;
export const ALLOWED_CONVERSATIONS_LIMIT = 200;

/** A folder that cannot be allowed; the page shows its message. */
export class AllowedFolderError extends AgentOperationRejectedError {
  constructor(message: string) { super('folder_not_allowed', message); }
}

export interface AllowedConversation { providerId: string; nativeSessionId: string }
type Saved = Array<[string, string[]]>;

export class AllowedFolders {
  private conversations: Promise<Map<string, string[]>>;
  private writing: Promise<unknown> = Promise.resolve();

  constructor(private readonly file?: string, private readonly home?: string, private readonly privateFolders: readonly string[] = []) {
    this.conversations = file ? readFile(file, 'utf8').then(text => {
      const parsed: unknown = JSON.parse(text);
      if (!Array.isArray(parsed)) return new Map<string, string[]>();
      return new Map((parsed as Saved).filter(entry => Array.isArray(entry) && typeof entry[0] === 'string' && Array.isArray(entry[1]))
        .slice(-ALLOWED_CONVERSATIONS_LIMIT)
        .map(([key, folders]) => [key, folders.filter(folder => typeof folder === 'string' && isAbsolute(folder)).slice(-ALLOWED_FOLDERS_LIMIT)]));
    }).catch(() => new Map()) : Promise.resolve(new Map());
  }

  async list(conversation: AllowedConversation): Promise<readonly string[]> {
    return [...(await this.conversations).get(keyOf(conversation)) ?? []];
  }

  async allow(conversation: AllowedConversation, folder: string): Promise<void> {
    if (!isAbsolute(folder)) throw new AllowedFolderError('Only an absolute folder can be allowed.');
    const home = await canonicalHome(this.home);
    if (neverShared(folder, home, this.privateFolders)) throw new AllowedFolderError(NEVER_SHARED_REASON);
    let canonical: string;
    try {
      canonical = await realpath(folder);
      if (!(await stat(canonical)).isDirectory()) throw new Error();
    } catch { throw new AllowedFolderError('The folder does not exist on this computer.'); }
    if (neverShared(canonical, home, this.privateFolders)) throw new AllowedFolderError(NEVER_SHARED_REASON);
    if (tooBroad(canonical, home)) throw new AllowedFolderError('This folder holds far more than one conversation\'s files, so it cannot be allowed.');
    const conversations = await this.conversations, key = keyOf(conversation);
    const current = conversations.get(key) ?? [];
    if (current.includes(canonical)) return;
    conversations.delete(key);
    conversations.set(key, [...current, canonical].slice(-ALLOWED_FOLDERS_LIMIT));
    while (conversations.size > ALLOWED_CONVERSATIONS_LIMIT) conversations.delete(conversations.keys().next().value!);
    if (this.file) await this.save(this.file, [...conversations]);
  }

  private async save(file: string, saved: Saved): Promise<void> {
    const pending = this.writing.then(async () => {
      const temp = join(dirname(file), `${randomUUID()}.tmp`), handle = await open(temp, 'wx', 0o600);
      try { await handle.writeFile(JSON.stringify(saved)); await handle.sync(); } finally { await handle.close(); }
      await rename(temp, file);
    });
    this.writing = pending.catch(() => undefined);
    await pending;
  }
}

const keyOf = (conversation: AllowedConversation) => `${conversation.providerId}\0${conversation.nativeSessionId}`;
