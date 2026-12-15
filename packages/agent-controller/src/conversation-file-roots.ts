import { homedir } from 'node:os';
import { isAbsolute, parse, relative, resolve, sep } from 'node:path';

/**
 * The folders of a conversation on this Host, where a file one of its messages names may be opened (message-links L12).
 *
 * Contract.
 * - The conversation is the session and every session started under it on this Host, transitively: its native children (subagents),
 *   its sub-sessions, routine runs and answer sessions. At most `CONVERSATION_SESSION_LIMIT` sessions are visited.
 * - Each session contributes the folders it works in (its working directory, a worktree sub-session's worktree) and every checkout of the
 *   git repository each folder is in: the main checkout and each worktree `git worktree list` names, such as one an agent added beside it.
 * - The Host's workspaces count too, except one too broad to stand for a conversation: the filesystem root, the home directory or one
 *   of its ancestors.
 * - The folders the Host owner allowed on this Host (`allowed-folders.ts`) count for every conversation.
 * - Paths are returned as given, absolute and without duplicates; the reader resolves symlinks and leaves out the ones that no longer exist.
 *
 * Ports only: no clock, no state.
 */
export interface ConversationSession { providerId: string; nativeSessionId: string }

export interface ConversationFileRootsPorts {
  /** Where the session works: its working directory, and a worktree sub-session's worktree. */
  directories(session: ConversationSession): Promise<readonly string[]>;
  /** The sessions started under this one on this Host: native children, sub-sessions, routine runs and answer sessions. */
  children(session: ConversationSession): readonly ConversationSession[];
  /** Every checkout of the git repository a folder is in; none outside a repository. */
  checkouts(directory: string): Promise<readonly string[]>;
  /** The Host's configured workspaces. */
  workspaces(): Promise<readonly string[]>;
  /** The folders the Host owner allowed on this Host for every conversation. */
  allowed?(): Promise<readonly string[]>;
  home?: string;
}

export const CONVERSATION_SESSION_LIMIT = 64;

export async function conversationFileRoots(session: ConversationSession, ports: ConversationFileRootsPorts): Promise<string[]> {
  const seen = new Set<string>(), queue = [session], sessions: ConversationSession[] = [];
  while (queue.length && sessions.length < CONVERSATION_SESSION_LIMIT) {
    const next = queue.shift()!, key = `${next.providerId}\0${next.nativeSessionId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    sessions.push(next);
    queue.push(...ports.children(next));
  }
  const directories = (await Promise.all(sessions.map(member => ports.directories(member).catch(() => [])))).flat().filter(isAbsolute);
  const checkouts = (await Promise.all([...new Set(directories)].map(directory => ports.checkouts(directory).catch(() => [])))).flat().filter(isAbsolute);
  const home = resolve(ports.home ?? homedir());
  const workspaces = (await ports.workspaces().catch(() => [])).filter(path => isAbsolute(path) && !tooBroad(resolve(path), home));
  const allowed = (await ports.allowed?.().catch(() => []) ?? []).filter(isAbsolute);
  return [...new Set([...directories, ...checkouts, ...workspaces, ...allowed].map(path => resolve(path)))];
}

/** The filesystem root, the home directory or an ancestor of it: a folder that holds far more than one conversation's files. */
export function tooBroad(path: string, home: string): boolean {
  if (path === parse(path).root) return true;
  const below = relative(path, home);
  return below === '' || (below !== '..' && !below.startsWith(`..${sep}`) && !isAbsolute(below));
}
