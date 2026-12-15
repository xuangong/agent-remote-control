import { describe, expect, test } from 'vitest';
import { neverShared } from '@orchardworks/agent-session-runtime';
import { hostPrivateFolders } from './provider-private-folders.js';
import { hostProviderIds, hostProviderPrivateFolders } from './registrations.js';

const home = '/home/person';

describe('the private folders of the Host\'s agent CLIs', () => {
  test('every provider the Host runs, and DSH, says where its CLI keeps its secrets', () => {
    for (const providerId of [...hostProviderIds, 'dsh' as const]) expect(hostProviderPrivateFolders[providerId], providerId).not.toHaveLength(0);
  });

  // One case per entry, a path only that entry withholds: the policy's own tables do not cover it, so dropping the entry fails its case.
  const cases: Array<[string, string]> = [
    ['codex', `${home}/.codex/auth.json`], ['claude', `${home}/.claude/settings.json`], ['claude', `${home}/.claude.json`],
    ['copilot', `${home}/.copilot/config.json`], ['opencode', `${home}/.local/share/opencode/auth.json`],
    ['opencode', `${home}/.local/state/opencode/history.json`], ['opencode', `${home}/.cache/opencode/models.json`],
    ['pi', `${home}/.pi/agent/auth.json`], ['dsh', `${home}/.dsh/agent-remote-control/state.json`],
  ];
  test.each(cases)('%s: %s is never shared, and only through the provider list', (_provider, path) => {
    expect(neverShared(path, home, hostPrivateFolders({}))).toBe(true);
    expect(neverShared(path, home)).toBe(false);
  });

  test('a CLI home moved elsewhere through the environment is never shared either', () => {
    const folders = hostPrivateFolders({ CODEX_HOME: '/data/codex-home', AGENT_HOST_CLAUDE_HOME: '/data/claude-home', COPILOT_HOME: 'relative/ignored' });
    expect(neverShared('/data/codex-home/auth.json', home, folders)).toBe(true);
    expect(neverShared('/data/claude-home/settings.json', home, folders)).toBe(true);
    expect(folders).not.toContain('relative/ignored');
    expect(neverShared('/data/renders/frame.png', home, folders)).toBe(false);
  });
});
