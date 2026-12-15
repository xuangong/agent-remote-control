import { describe, expect, test } from 'vitest';
import { conversationFileRoots, CONVERSATION_SESSION_LIMIT, type ConversationFileRootsPorts, type ConversationSession } from './conversation-file-roots.js';

const bot: ConversationSession = { providerId: 'codex', nativeSessionId: 'bot' };
const sub: ConversationSession = { providerId: 'claude', nativeSessionId: 'sub' };
const subagent: ConversationSession = { providerId: 'claude', nativeSessionId: 'sub-agent' };
const routine: ConversationSession = { providerId: 'codex', nativeSessionId: 'routine-run' };
const stranger: ConversationSession = { providerId: 'codex', nativeSessionId: 'stranger' };

function ports(overrides: Partial<ConversationFileRootsPorts> = {}): ConversationFileRootsPorts {
  const tree: Record<string, ConversationSession[]> = { bot: [sub, routine], sub: [subagent] };
  const folders: Record<string, string[]> = {
    bot: ['/work/dentalrendering'],
    sub: ['/work/dentalrendering', '/work/dentalrendering/.agent-remote/worktrees/team/sub'],
    'sub-agent': ['/scratch/sub-agent'],
    'routine-run': ['/work/routines'],
    stranger: ['/work/unrelated'],
  };
  const repositories: Record<string, string[]> = {
    '/work/dentalrendering': ['/work/dentalrendering', '/work/dental-astra', '/work/dentalrendering/.agent-remote/worktrees/team/sub'],
  };
  return {
    children: session => tree[session.nativeSessionId] ?? [],
    directories: async session => folders[session.nativeSessionId] ?? [],
    checkouts: async directory => repositories[directory] ?? [],
    workspaces: async () => ['/srv/workspace'],
    home: '/Users/owner',
    ...overrides,
  };
}

describe('conversation file roots', () => {
  test('a bot chat opens what its sub-sessions, their subagents and its routine runs produced, and the worktrees their repositories hold', async () => {
    const roots = await conversationFileRoots(bot, ports());
    expect(roots).toEqual(expect.arrayContaining([
      '/work/dentalrendering',
      // A sub-session's own worktree.
      '/work/dentalrendering/.agent-remote/worktrees/team/sub',
      // A worktree an agent added beside the repository (`git worktree add ../dental-astra`), as the owner's sub-session did.
      '/work/dental-astra',
      // A subagent of the sub-session, working elsewhere.
      '/scratch/sub-agent',
      '/work/routines',
      // The Host's workspace.
      '/srv/workspace',
    ]));
    expect(roots).not.toContain('/work/unrelated');
    expect(new Set(roots).size).toBe(roots.length);
  });

  test('a sub-session\'s own chat covers what is under it, not its bot\'s other folders', async () => {
    const roots = await conversationFileRoots(sub, ports());
    expect(roots).toContain('/scratch/sub-agent');
    expect(roots).not.toContain('/work/routines');
    expect(roots).not.toContain('/work/unrelated');
  });

  test('a workspace that is the filesystem root, the home directory or an ancestor of it is too broad to count', async () => {
    const roots = await conversationFileRoots(bot, ports({ workspaces: async () => ['/', '/Users', '/Users/owner', '/Users/owner/projects', 'relative/path'] }));
    expect(roots).toContain('/Users/owner/projects');
    for (const broad of ['/', '/Users', '/Users/owner', 'relative/path']) expect(roots).not.toContain(broad);
  });

  test('a folder that cannot be read leaves the others, and a cycle or a very large tree ends', async () => {
    const roots = await conversationFileRoots(bot, ports({
      checkouts: async () => { throw new Error('not a repository'); },
      workspaces: async () => { throw new Error('unavailable'); },
      children: session => session.nativeSessionId === 'bot' ? [bot, sub] : [],
    }));
    expect(roots).toEqual(['/work/dentalrendering', '/work/dentalrendering/.agent-remote/worktrees/team/sub']);

    let visited = 0;
    await conversationFileRoots(bot, ports({
      children: session => [{ providerId: 'codex', nativeSessionId: `${session.nativeSessionId}+` }, { providerId: 'codex', nativeSessionId: `${session.nativeSessionId}-` }],
      directories: async () => { visited += 1; return []; },
    }));
    expect(visited).toBe(CONVERSATION_SESSION_LIMIT);
  });
});
