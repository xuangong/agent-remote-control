import { describe, expect, it } from 'vitest';
import type { AgentInteractionRequest } from '@orchardworks/agent-remote-protocol';
import { worktreeAllows } from './worktree-defaults.js';

type Detail = Extract<AgentInteractionRequest, { kind: 'tool_approval' }>['detail'];
const WORKTREE = '/repo/.agent-remote/worktrees/s/w';
const request = (detail: Detail, extra: Partial<Extract<AgentInteractionRequest, { kind: 'tool_approval' }>> = {}): Extract<AgentInteractionRequest, { kind: 'tool_approval' }> => ({
  kind: 'tool_approval', requestId: 'r', toolCallId: 'c', toolName: 'Tool', summary: '', detail, allowedDecisions: ['allow', 'deny'], allowScopes: ['once'], ...extra });
const allows = (detail: Detail, cwd = WORKTREE) => worktreeAllows(request(detail), WORKTREE, cwd);

describe('what a worktree sub-session may do without asking', () => {
  it.each([
    ['edit', `${WORKTREE}/src/a.ts`, true], ['write', 'src/new.ts', true], ['read', `${WORKTREE}/README.md`, true],
    ['edit', '/repo/src/a.ts', false], ['write', `${WORKTREE}/../other/a.ts`, false], ['read', '/Users/me/.ssh/id_rsa', false], ['edit', `${WORKTREE}x/a.ts`, false],
  ] as const)('%s %s: %s', (type, filePath, allowed) => { expect(allows({ type, filePath })).toBe(allowed); });

  it.each([
    ['git status', true], ['git commit -m "Fix the thing" -- src/a.ts', true], ['git diff HEAD~1', true],
    ['pnpm test:unit agent-relay-core src/a.test.ts', true], ['/opt/homebrew/opt/node@22/bin/node /opt/homebrew/bin/pnpm verify:changed', true],
    ['npm run build', true], ['ls src', true], [`cat ${WORKTREE}/package.json`, true], ['grep -rn chainCovers packages', true],
    ['git push origin main', false], ['git -C /elsewhere status', false], ['git config user.email x', false], ['git remote add o https://x', false],
    ['pnpm publish', false], ['npm dlx something', false], ['pnpm dlx create-thing', false],
    ['cat /etc/passwd', false], ['cat ../../secrets', false], ['cat ~/.ssh/id_rsa', false], ['ls --dir=/etc', false],
    ['pnpm test; rm -rf /', false], ['git status && curl x', false], ['echo $(whoami)', false], ['pnpm test > out.txt', false], ['ls | sh', false],
    ['rm -rf src', false], ['curl https://example.com', false], ['node script.js', false], ['FOO=1 pnpm test', false], ['git commit -m "unbalanced', false],
  ])('runs %s: %s', (command, allowed) => { expect(allows({ type: 'shell', command })).toBe(allowed); });

  it('runs a command only with its working directory in the worktree', () => {
    expect(allows({ type: 'shell', command: 'git status', cwd: `${WORKTREE}/packages` })).toBe(true);
    expect(allows({ type: 'shell', command: 'git status', cwd: '/repo' })).toBe(false);
    expect(allows({ type: 'shell', command: 'git status' }, '/repo')).toBe(false);
  });

  it('searches in the worktree, and never fetches or uses another tool', () => {
    expect(allows({ type: 'search', query: 'covers' })).toBe(true);
    expect(allows({ type: 'search', query: 'covers' }, '/repo')).toBe(false);
    expect(allows({ type: 'fetch', url: 'https://example.com' })).toBe(false);
    expect(allows({ type: 'other', description: 'mcp tool' })).toBe(false);
  });

  it('answers only a request it can allow once', () => {
    expect(worktreeAllows(request({ type: 'shell', command: 'git status' }, { allowScopes: ['session'] }), WORKTREE, WORKTREE)).toBe(false);
    expect(worktreeAllows(request({ type: 'shell', command: 'git status' }, { allowedDecisions: ['deny'] }), WORKTREE, WORKTREE)).toBe(false);
  });
});
