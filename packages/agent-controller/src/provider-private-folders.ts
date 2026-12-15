import { isAbsolute, join } from 'node:path';

/**
 * Where each agent CLI the Host runs keeps its credentials, settings and history: never served to a page (message-links L14).
 *
 * Contract.
 * - Every provider of `hostProviderIds`, and DSH, has an entry: `registrations.ts` holds the table to that list's type, so a new provider
 *   does not compile until it says where its CLI keeps its secrets.
 * - An entry resolves the CLI's homes from the Host's environment the way the CLI does: each variable that moves a home adds that
 *   absolute path, and the default place under the home directory always stays withheld too. Relative variable values are ignored.
 * - The settings home (`XDG_CONFIG_HOME`, by default `.config`) and the keyrings of the data home are withheld whole: a CLI's settings
 *   there are left to that rule.
 */
type Env = NodeJS.ProcessEnv;
type Homes = (env: Env) => ReadonlyArray<string | undefined>;

/** An environment variable's value when it is an absolute path. */
const absolute = (env: Env, name: string) => {
  const value = env[name]?.trim();
  return value && isAbsolute(value) ? value : undefined;
};
/** A CLI's folder in an XDG base directory: under the default base, and under the configured one when the environment moves it. */
const xdg = (env: Env, name: string, fallback: string, folder: string) => {
  const moved = absolute(env, name);
  return [join(fallback, folder), moved && join(moved, folder)];
};

export const PROVIDER_PRIVATE_FOLDERS = {
  codex: env => [absolute(env, 'AGENT_REMOTE_CODEX_HOME'), absolute(env, 'CODEX_HOME'), '.codex'],
  claude: env => [absolute(env, 'AGENT_HOST_CLAUDE_HOME'), absolute(env, 'CLAUDE_CONFIG_DIR'), '.claude', '.claude.json'],
  copilot: env => [absolute(env, 'AGENT_HOST_COPILOT_HOME'), absolute(env, 'COPILOT_HOME'), '.copilot'],
  // OpenCode follows the XDG base directories on every platform; its settings are in the settings home.
  opencode: env => [...xdg(env, 'XDG_DATA_HOME', '.local/share', 'opencode'), ...xdg(env, 'XDG_STATE_HOME', '.local/state', 'opencode'),
    ...xdg(env, 'XDG_CACHE_HOME', '.cache', 'opencode'), absolute(env, 'OPENCODE_CONFIG_DIR'), absolute(env, 'OPENCODE_CONFIG')],
  pi: env => [absolute(env, 'AGENT_HOST_PI_HOME'), absolute(env, 'PI_CODING_AGENT_DIR'), '.pi'],
  dsh: env => [absolute(env, 'DSH_HOME'), '.dsh'],
} as const satisfies Readonly<Record<string, Homes>>;

/** The Host's own state, and the settings and keyrings homes when the environment moves them off their defaults. */
const HOST_HOMES: Homes = env => [absolute(env, 'AGENT_HOST_STATE_DIR'), absolute(env, 'XDG_CONFIG_HOME'),
  absolute(env, 'XDG_DATA_HOME') && join(absolute(env, 'XDG_DATA_HOME')!, 'keyrings')];

/** Every place the Host never serves beyond the policy's own tables: paths under the home directory, or absolute paths. */
export function hostPrivateFolders(env: Env = process.env): string[] {
  const homes = [...Object.values(PROVIDER_PRIVATE_FOLDERS), HOST_HOMES].flatMap(homesOf => homesOf(env));
  return [...new Set(homes.filter((path): path is string => !!path))];
}
