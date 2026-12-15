import type { OpenCodeHostRegistrationOptions } from './opencode.js';
import { sanitizeNativeEnvironment } from './execution-policy.js';
import { NATIVE_LAUNCH_SETTING, NATIVE_LAUNCH_VARIABLE } from './native-processes/launch-marker.js';
import type { PiHostRegistrationOptions } from './pi.js';
import type { CopilotHostRegistrationOptions } from './copilot.js';
import type { ClaudeHostRegistrationOptions } from './claude.js';
import type { CodexHostRegistrationOptions } from './codex.js';
import type { AgentHostProviderRegistration } from './host.js';
import { PROVIDER_PRIVATE_FOLDERS } from './provider-private-folders.js';

export const hostProviderIds = ['codex', 'claude', 'copilot', 'opencode', 'pi'] as const;
export type HostProviderId = typeof hostProviderIds[number];
/** Where each provider's CLI keeps its secrets: a provider added above does not compile until it has an entry (message-links L14). */
export const hostProviderPrivateFolders: Readonly<Record<HostProviderId | 'dsh', (env: NodeJS.ProcessEnv) => ReadonlyArray<string | undefined>>> = PROVIDER_PRIVATE_FOLDERS;
interface HostRegistrationFactories {
  opencode(options: OpenCodeHostRegistrationOptions): Promise<AgentHostProviderRegistration>;
  pi(options: PiHostRegistrationOptions): Promise<AgentHostProviderRegistration>;
  copilot(options: CopilotHostRegistrationOptions): Promise<AgentHostProviderRegistration>;
  codex(options: CodexHostRegistrationOptions): Promise<AgentHostProviderRegistration>;
  claude(options: ClaudeHostRegistrationOptions): Promise<AgentHostProviderRegistration>;
}
const defaultFactories: HostRegistrationFactories = {
  opencode: async options => (await import('./opencode.js')).createOpenCodeHostRegistration(options),
  pi: async options => (await import('./pi.js')).createPiHostRegistration(options),
  copilot: async (options) => (await import('./copilot.js')).createCopilotHostRegistration(options),
  codex: async (options) => (await import('./codex.js')).createCodexHostRegistration(options),
  claude: async (options) => (await import('./claude.js')).createClaudeHostRegistration(options),
};

export function selectedHostProviders(env: NodeJS.ProcessEnv): HostProviderId[] {
  const selected = (env.AGENT_HOST_PROVIDERS ?? 'codex').split(',').map((value) => value.trim());
  const providers = new Set<HostProviderId>();
  for (const provider of selected) {
    if (provider !== 'codex' && provider !== 'claude' && provider !== 'copilot' && provider !== 'opencode' && provider !== 'pi') throw new Error(`Unknown or empty Agent Host provider: ${provider || '(empty)'}. Use a comma-separated selection of codex, claude, copilot, opencode, pi.`);
    if (providers.has(provider)) throw new Error(`Duplicate Agent Host provider: ${provider}.`);
    providers.add(provider);
  }
  return [...providers];
}

export async function createHostRegistrations(env: NodeJS.ProcessEnv, onDiagnostic?: (line: string) => void,
  factories: HostRegistrationFactories = defaultFactories): Promise<AgentHostProviderRegistration[]> {
  const providers = selectedHostProviders(env);
  const configuredMode = env.AGENT_HOST_CODEX_CONNECTION ?? 'shared';
  const connectionMode = 'shared';
  if (providers.includes('codex') && configuredMode !== 'private' && configuredMode !== 'shared') throw new Error('Codex connection mode must be private or shared.');
  if (providers.includes('codex') && configuredMode === 'private') onDiagnostic?.('Codex Controller sessions now use the shared daemon; AGENT_HOST_CODEX_CONNECTION=private is ignored.');
  const workspace = env.AGENT_HOST_WORKSPACE ?? env.AGENT_REMOTE_WORKSPACE ?? process.cwd();
  const common = { env: sanitizeNativeEnvironment(env), onDiagnostic, restrictedNative: env.AGENT_HOST_TRUSTED_FULL_CONTROL !== '1', workspaces: workspace ? [{ id: workspace, name: workspace, path: workspace }] : [] };
  const registrations: AgentHostProviderRegistration[] = [];
  try {
    for (const provider of providers) {
      const nativeEnv = { ...common.env };
      // Every session CLI carries this run's launch marker, so reconciliation knows it by parent pid and marker (`native-processes/`).
      if (env[NATIVE_LAUNCH_SETTING]) nativeEnv[NATIVE_LAUNCH_VARIABLE] = env[NATIVE_LAUNCH_SETTING];
      if (env.AGENT_HOST_GATEWAY_SETUP === '1') {
        if (provider !== 'codex') nativeEnv.CODEX_GATEWAY_API_KEY = undefined;
        if (provider !== 'claude') nativeEnv.ANTHROPIC_API_KEY = undefined;
      }
      registrations.push(provider === 'codex'
        ? await factories.codex({ ...common, env: nativeEnv, executable: env.AGENT_HOST_CODEX ?? env.AGENT_REMOTE_CODEX_EXECUTABLE, codexHome: env.AGENT_REMOTE_CODEX_HOME,
          connectionMode, socketPath: env.AGENT_HOST_CODEX_SOCKET, userSkills: env.AGENT_HOST_CODEX_USER_SKILLS !== '0',
          restrictedNative: (env.AGENT_HOST_CODEX_TRUST_SHARED ?? '1') === '1' ? false : common.restrictedNative })
        : provider === 'opencode'
        ? await factories.opencode({ workspaces: common.workspaces, restrictedNative: (env.AGENT_HOST_OPENCODE_TRUST_SHARED ?? '1') === '1' ? false : common.restrictedNative, onDiagnostic,
          probe: env.AGENT_HOST_PROVIDER_DISCOVERY === '1', serverUrl: env.AGENT_HOST_OPENCODE_URL, callbackConfigPath: env.AGENT_HOST_OPENCODE_CALLBACK_CONFIG, username: env.AGENT_HOST_OPENCODE_USERNAME, password: env.AGENT_HOST_OPENCODE_PASSWORD })
        : provider === 'pi'
        ? await factories.pi({ ...common, env: nativeEnv, executable: env.AGENT_HOST_PI, piHome: env.AGENT_HOST_PI_HOME })
        : provider === 'copilot'
        ? await factories.copilot({ ...common, env: nativeEnv, executable: env.AGENT_HOST_COPILOT, copilotHome: env.AGENT_HOST_COPILOT_HOME })
        : await factories.claude({ ...common, env: nativeEnv, executable: env.AGENT_HOST_CLAUDE, claudeHome: env.AGENT_HOST_CLAUDE_HOME }));
    }
    return registrations;
  } catch (error) {
    await Promise.allSettled(registrations.map(({ directory }) => Promise.resolve().then(() => directory.close())));
    throw error;
  }
}
