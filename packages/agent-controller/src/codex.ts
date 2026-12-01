import { homedir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { SessionReferenceStore } from './session-reference.js';
import { sanitizeNativeEnvironment } from './execution-policy.js';
import { resolveNativeExecutable } from './platform/executables/index.js';
import { checkNativeVersion, compareVersions, type NativeVersionSpec } from './native-probe.js';
import { CodexAppServerProvider, type CodexAppServerProviderOptions } from './providers.js';
import { createCodexSessionDirectory } from './directory.js';
import type { AgentHostProviderRegistration, AgentHostWorkspace } from './host.js';

export const codexVersionSpec: NativeVersionSpec = { name: 'Codex', minimum: '0.148.0', parse: stdout => /^codex-cli (\d+\.\d+\.\d+)/.exec(stdout.trim())?.[1] };

export interface CodexHostRegistrationOptions extends CodexAppServerProviderOptions {
  workspaces?: readonly AgentHostWorkspace[];
  codexHome?: string;
  referenceDirectory?: string;
}

export async function createCodexHostRegistration(options: CodexHostRegistrationOptions = {}): Promise<AgentHostProviderRegistration> {
  const env = { ...sanitizeNativeEnvironment(options.env ?? {}), ...(options.codexHome ? { CODEX_HOME: options.codexHome } : {}) };
  const executable = resolveNativeExecutable(options.executable ?? 'codex', '@openai/codex/bin/codex.js', env);
  const version = await checkNativeVersion(executable, env, codexVersionSpec);
  const provider = new CodexAppServerProvider({ ...options, executable, env });
  const scope = createHash('sha256').update(JSON.stringify([env.CODEX_HOME ?? join(homedir(), '.codex'), options.socketPath ?? '', options.connectionMode ?? 'private'])).digest('hex');
  const references = compareVersions(version, '0.155.0') >= 0
    ? new SessionReferenceStore(options.referenceDirectory ?? join(homedir(), '.agent-remote-control', 'session-references', 'codex', scope)) : undefined;
  return { preservesWorkOnDisconnect: options.connectionMode === 'shared', nativeVersion: version, nativeExecutable: executable,
    nativePermissionControl: options.connectionMode === 'shared' && !options.restrictedNative,
    adapter: provider, directory: createCodexSessionDirectory(provider, options.workspaces ?? [], references, { file: join(options.referenceDirectory ?? join(homedir(), '.agent-remote-control', 'session-references', 'codex', scope), 'listing.json') }) };
}
