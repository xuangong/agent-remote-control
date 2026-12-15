import type { AgentHostDirectory, SessionBinding } from './session-core/types.js';
import { AllowedFolders } from './allowed-folders.js';
import { conversationFileRoots, type ConversationSession } from './conversation-file-roots.js';
import { repositoryCheckouts } from './worktrees.js';

/** What the Host knows of its sessions, read when a file is asked for. */
export interface HostConversationFolderAccess {
  byAgent(agentId: string): SessionBinding | undefined;
  byNative(providerId: string, nativeSessionId: string): SessionBinding | undefined;
  family(providerId: string, nativeSessionId: string): readonly SessionBinding[];
  /** The working directory of a session the Host holds open now. */
  liveWorkingDirectory(agentId: string): string | undefined;
  /** The sub-sessions, routine runs and answer sessions a session started on this Host (`TeamRuntime.startedBy`). */
  startedBy(session: ConversationSession): Array<ConversationSession & { directories: string[] }>;
  directory(providerId: string): AgentHostDirectory | undefined;
  directories(): readonly AgentHostDirectory[];
  allowedWorkspaceRoots?: readonly string[];
  allowedFoldersFile?: string;
}

/**
 * The Host's side of message-links L12 and L13: the folders of the conversation an agent's session belongs to, and the folders the
 * owner allowed, remembered for every conversation.
 */
export function createHostConversationFolders(access: HostConversationFolderAccess) {
  const allowedFolders = new AllowedFolders(access.allowedFoldersFile);
  const key = (session: ConversationSession) => `${session.providerId}\0${session.nativeSessionId}`;
  return {
    allow: (folder: string) => allowedFolders.allow(folder),
    async roots(agentId: string): Promise<readonly string[]> {
      const binding = access.byAgent(agentId);
      if (!binding) return [];
      const seatDirectories = new Map<string, string[]>();
      return conversationFileRoots(binding, {
        children: session => {
          const native = access.family(session.providerId, session.nativeSessionId).filter(child => child.parentNativeSessionId === session.nativeSessionId);
          const seats = access.startedBy(session);
          for (const seat of seats) seatDirectories.set(key(seat), seat.directories);
          return [...native, ...seats];
        },
        directories: async session => {
          const own = access.byNative(session.providerId, session.nativeSessionId);
          const cwd = (own && access.liveWorkingDirectory(own.agentId))
            ?? await access.directory(session.providerId)?.sessionWorkspace?.(session.nativeSessionId).catch(() => undefined);
          return [...(cwd ? [cwd] : []), ...(seatDirectories.get(key(session)) ?? [])];
        },
        checkouts: directory => repositoryCheckouts(directory),
        workspaces: async () => [...(access.allowedWorkspaceRoots ?? []),
          ...(await Promise.all(access.directories().map(async directory => (await directory.workspaces()).map(workspace => workspace.path)))).flat()],
        allowed: () => allowedFolders.list(),
      });
    },
  };
}
