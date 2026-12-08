import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {mkdir, realpath} from 'node:fs/promises';
import { sanitizeNativeEnvironment } from './execution-policy.js';
import { checkNativeVersion, type NativeVersionSpec } from './native-probe.js';
import { CopilotAgentProvider, type CopilotAgentProviderOptions } from './providers.js';
import { copilotExecutable } from './copilot-executable.js';
import { createCopilotSessionDirectory } from './copilot-directory.js';
import type { AgentHostProviderRegistration, AgentHostWorkspace } from './host.js';
import {SessionReferenceStore} from './session-reference.js';
import {SessionPermissionModeStore} from './permission-mode-store.js';
import { atomicWriteFile } from '@orchardworks/agent-platform';

const isToolApprovalMode = (mode: unknown): mode is 'ask' | 'allow' => mode === 'ask' || mode === 'allow';

export const copilotVersionSpec: NativeVersionSpec = { name: 'GitHub Copilot CLI', minimum: '1.0.83', minimumTimeoutMs: 30_000,
  parse: stdout => /^GitHub Copilot CLI (\d+\.\d+\.\d+)\.?(?:\s|$)/.exec(stdout.trim())?.[1] };

export interface CopilotHostRegistrationOptions {
  executable?: string;
  copilotHome?: string;
  env?: NodeJS.ProcessEnv;
  requestTimeoutMs?: number;
  onDiagnostic?: (line: string) => void;
  workspaces?: readonly AgentHostWorkspace[];
  referenceDirectory?: string;
  nativeSessionConfig?: CopilotAgentProviderOptions['nativeSessionConfig'];
  useLoggedInUser?: CopilotAgentProviderOptions['useLoggedInUser'];
  /** Where each session's last confirmed tool approval mode is kept; defaults to the Controller state for this profile. */
  permissionModeDirectory?: string;
}

export async function createCopilotHostRegistration(options: CopilotHostRegistrationOptions = {}): Promise<AgentHostProviderRegistration> {
  const env: NodeJS.ProcessEnv = { ...sanitizeNativeEnvironment(options.env ?? {}), ...(options.copilotHome ? { COPILOT_HOME: options.copilotHome } : {}) };
  const executable = await copilotExecutable(options.executable, env);
  const version = await checkNativeVersion(executable, { ...env, COPILOT_AUTO_UPDATE: 'false' }, copilotVersionSpec);
  const profile = env.COPILOT_HOME ?? join(env.HOME ?? env.USERPROFILE ?? homedir(), '.copilot');
  await mkdir(profile, {recursive: true});
  const canonicalProfile = await realpath(profile);
  const ownership = {root: join(canonicalProfile, '.arc-session-owners'), onDiagnostic: (event: unknown) => options.onDiagnostic?.(JSON.stringify(event))};
  const scope = createHash('sha256').update(canonicalProfile).digest('hex');
  const references = new SessionReferenceStore(options.referenceDirectory ?? join(homedir(), '.agent-remote-control', 'session-references', 'copilot', scope), 'copilot');
  const permissionModes = new SessionPermissionModeStore(options.permissionModeDirectory ?? join(homedir(), '.agent-remote-control', 'session-permissions', 'copilot', scope), isToolApprovalMode, atomicWriteFile);
  const provider = new CopilotAgentProvider({ executable, env, requestTimeoutMs: options.requestTimeoutMs, onDiagnostic: options.onDiagnostic, permissionModes,
    nativeSessionConfig: options.nativeSessionConfig, useLoggedInUser: options.useLoggedInUser });
  try {
    return { nativeVersion: version, nativeExecutable: executable, adapter: provider, directory: createCopilotSessionDirectory(provider, options.workspaces ?? [], ownership, references) };
  } catch (error) { await provider.dispose(); throw error; }
}
