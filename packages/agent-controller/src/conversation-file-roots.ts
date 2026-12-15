import { isAbsolute, resolve } from 'node:path';

/**
 * The folders of a conversation on this Host, where a file one of its messages names may be opened (message-links L12).
 *
 * Contract.
 * - The conversation is the session and every session started under it on this Host, transitively: its native children (subagents),
 *   its sub-sessions, routine runs and answer sessions. At most `CONVERSATION_SESSION_LIMIT` sessions are visited.
 * - Each session contributes the folders it works in (its working directory, a worktree sub-session's worktree) and every checkout of the
 *   git repository each folder is in: the main checkout and each worktree `git worktree list` names, such as one an agent added beside it.
 * - The Host's workspaces count too, and the folders the Host owner allowed for this conversation (`allowed-folders.ts`).
 * - These are candidates, returned as given, absolute and without duplicates. The reader's one policy (`host-file-policy.ts` in
 *   agent-session-runtime) resolves each and never uses one that is missing, too broad (the filesystem root, the home directory or an
 *   ancestor of it) or never shared.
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
  /** The folders the Host owner allowed for this conversation on this Host. */
  allowed?(): Promise<readonly string[]>;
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
  const workspaces = (await ports.workspaces().catch(() => [])).filter(isAbsolute);
  const allowed = (await ports.allowed?.().catch(() => []) ?? []).filter(isAbsolute);
  return [...new Set([...directories, ...checkouts, ...workspaces, ...allowed].map(path => resolve(path)))];
}
