import { describe, expect, test } from 'vitest';
import { neverShared } from '@orchardworks/agent-session-runtime';
import { hostPrivateFolders } from './provider-private-folders.js';
import { hostProviderIds, hostProviderPrivateFolders } from './registrations.js';

const home = '/home/person';

describe('the private folders of the Host\'s agent CLIs', () => {
  test('every provider the Host runs, and DSH, says where its CLI keeps its secrets', () => {
    for (const providerId of [...hostProviderIds, 'dsh' as const]) expect(hostProviderPrivateFolders[providerId]({}).filter(Boolean), providerId).not.toHaveLength(0);
  });

  // One case per entry, a path only that entry withholds: the policy's own tables do not cover it, so dropping the entry fails its case.
  const defaults: Array<[string, string]> = [
    ['codex', `${home}/.codex/auth.json`], ['claude', `${home}/.claude/settings.json`], ['claude', `${home}/.claude.json`],
    ['copilot', `${home}/.copilot/config.json`], ['opencode', `${home}/.local/share/opencode/auth.json`],
    ['opencode', `${home}/.local/state/opencode/history.json`], ['opencode', `${home}/.cache/opencode/models.json`],
    ['pi', `${home}/.pi/agent/auth.json`], ['dsh', `${home}/.dsh/agent-remote-control/state.json`],
  ];
  test.each(defaults)('%s: %s is never shared, and only through the provider list', (_provider, path) => {
    expect(neverShared(path, home, hostPrivateFolders({}))).toBe(true);
    expect(neverShared(path, home)).toBe(false);
  });

  // One case per variable that moves a home: the moved home is withheld only when the variable names it.
  const moved: Array<[string, string, string]> = [
    ['AGENT_REMOTE_CODEX_HOME', '/data/moved', '/data/moved/auth.json'], ['CODEX_HOME', '/data/moved', '/data/moved/auth.json'],
    ['AGENT_HOST_CLAUDE_HOME', '/data/moved', '/data/moved/settings.json'], ['CLAUDE_CONFIG_DIR', '/data/moved', '/data/moved/.claude.json'],
    ['AGENT_HOST_COPILOT_HOME', '/data/moved', '/data/moved/config.json'], ['COPILOT_HOME', '/data/moved', '/data/moved/config.json'],
    ['XDG_DATA_HOME', '/data/moved', '/data/moved/opencode/auth.json'], ['XDG_STATE_HOME', '/data/moved', '/data/moved/opencode/history.json'],
    ['XDG_CACHE_HOME', '/data/moved', '/data/moved/opencode/models.json'],
    ['OPENCODE_CONFIG_DIR', '/data/moved', '/data/moved/opencode.json'], ['OPENCODE_CONFIG', '/data/moved/opencode.json', '/data/moved/opencode.json'],
    ['AGENT_HOST_PI_HOME', '/data/moved', '/data/moved/auth.json'], ['PI_CODING_AGENT_DIR', '/data/moved', '/data/moved/auth.json'],
    ['DSH_HOME', '/data/moved', '/data/moved/state.json'], ['AGENT_HOST_STATE_DIR', '/data/moved', '/data/moved/state.json'],
    ['XDG_CONFIG_HOME', '/data/moved', '/data/moved/gh/hosts.yml'], ['XDG_DATA_HOME', '/data/moved', '/data/moved/keyrings/login.keyring'],
  ];
  test.each(moved)('%s=%s withholds %s', (variable, value, path) => {
    expect(neverShared(path, home, hostPrivateFolders({ [variable]: value }))).toBe(true);
    expect(neverShared(path, home, hostPrivateFolders({}))).toBe(false);
  });

  test('a moved home keeps the default withheld, and withholds no more of the moved base folder than the CLI keeps there', () => {
    const folders = hostPrivateFolders({ CODEX_HOME: '/data/codex-home', XDG_DATA_HOME: '/data/xdg', XDG_STATE_HOME: '/data/xdg-state', COPILOT_HOME: 'relative/ignored' });
    expect(neverShared(`${home}/.codex/auth.json`, home, folders)).toBe(true);
    expect(neverShared(`${home}/.local/share/opencode/auth.json`, home, folders)).toBe(true);
    expect(neverShared('/data/xdg/renders/frame.png', home, folders)).toBe(false);
    expect(neverShared('/data/xdg-state/renders/frame.png', home, folders)).toBe(false);
    expect(folders).not.toContain('relative/ignored');
    expect(neverShared('/data/renders/frame.png', home, folders)).toBe(false);
  });
});
