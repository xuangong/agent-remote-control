import { isAbsolute } from 'node:path';
import type { HostProviderId } from './registrations.js';

/**
 * Where each agent CLI the Host runs keeps its credentials, settings and history: never served to a page (message-links L14).
 *
 * Contract.
 * - Every provider of `hostProviderIds`, and DSH, has an entry: the table's type requires one, so a new provider cannot be added without
 *   saying where its CLI keeps its secrets. Paths are under the home directory; one that a general rule of `host-file-policy.ts` already
 *   covers (`.config/...`) is left to it.
 * - `hostPrivateFolders` adds the homes a Host configures elsewhere through its environment, as absolute paths.
 */
export const PROVIDER_PRIVATE_FOLDERS: Readonly<Record<HostProviderId | 'dsh', readonly string[]>> = {
  codex: ['.codex'],
  claude: ['.claude', '.claude.json'],
  copilot: ['.copilot'],
  // OpenCode's settings are under `.config/opencode`, which the general rule withholds.
  opencode: ['.local/share/opencode', '.local/state/opencode', '.cache/opencode'],
  pi: ['.pi'],
  dsh: ['.dsh'],
};

/** The environment variables that move a CLI's home elsewhere. */
const CONFIGURED_HOMES = ['CODEX_HOME', 'AGENT_REMOTE_CODEX_HOME', 'AGENT_HOST_CLAUDE_HOME', 'CLAUDE_CONFIG_DIR', 'AGENT_HOST_COPILOT_HOME', 'COPILOT_HOME',
  'AGENT_HOST_PI_HOME', 'PI_CODING_AGENT_DIR', 'DSH_HOME', 'AGENT_HOST_STATE_DIR'];

export function hostPrivateFolders(env: NodeJS.ProcessEnv = process.env): string[] {
  const configured = CONFIGURED_HOMES.map(name => env[name]?.trim()).filter((path): path is string => !!path && isAbsolute(path));
  return [...new Set([...Object.values(PROVIDER_PRIVATE_FOLDERS).flat(), ...configured])];
}
