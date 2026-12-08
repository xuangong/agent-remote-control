import { atomicWriteFile } from '@orchardworks/agent-platform';
import { loadClaudeProvider } from './providers.js';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {mkdir, realpath} from 'node:fs/promises';
import { sanitizeNativeEnvironment } from './execution-policy.js';
import { resolveNativeExecutable } from './platform/executables/index.js';
import { checkNativeVersion, type NativeVersionSpec } from './native-probe.js';
import { createClaudeSessionDirectory } from './claude-directory.js';
import type { AgentHostProviderRegistration, AgentHostWorkspace } from './host.js';
import {SessionReferenceStore} from './session-reference.js';
import {SessionCreationStore} from './session-creation-store.js';
import {SessionPermissionModeStore} from './permission-mode-store.js';

export const claudeVersionSpec: NativeVersionSpec = { name: 'Claude Code', minimum: '2.1.247', parse: stdout => /^(\d+\.\d+\.\d+) \(Claude Code\)$/.exec(stdout.trim())?.[1] };

export interface ClaudeHostRegistrationOptions {
  executable?: string;
  restrictedNative?: boolean;
  env?: NodeJS.ProcessEnv;
  requestTimeoutMs?: number;
  onDiagnostic?: (line: string) => void;
  workspaces?: readonly AgentHostWorkspace[];
  claudeHome?: string;
  referenceDirectory?: string;
  /** Where the creation handles of sessions created here are kept; defaults to the Controller state for this profile. */
  creationDirectory?: string;
  /** Where each session's last confirmed permission mode is kept; defaults to the Controller state for this profile. */
  permissionModeDirectory?: string;
}
export async function createClaudeHostRegistration(options: ClaudeHostRegistrationOptions = {}): Promise<AgentHostProviderRegistration> {
  const env: NodeJS.ProcessEnv = { ...sanitizeNativeEnvironment(options.env ?? {}), ...(options.claudeHome ? { CLAUDE_CONFIG_DIR: options.claudeHome } : {}) };
  const executable = resolveNativeExecutable(options.executable ?? 'claude', '@anthropic-ai/claude-code/cli.js', env);
  const version = await checkNativeVersion(executable, env, claudeVersionSpec);
  const { ClaudeAgentProvider, isResumableClaudePermissionMode } = await loadClaudeProvider();
  const profile = env.CLAUDE_CONFIG_DIR ?? join(env.HOME ?? env.USERPROFILE ?? homedir(), '.claude');
  await mkdir(profile, {recursive: true});
  const canonicalProfile = await realpath(profile);
  const scope = createHash('sha256').update(canonicalProfile).digest('hex');
  const permissionModes = new SessionPermissionModeStore(options.permissionModeDirectory ?? join(homedir(), '.agent-remote-control', 'session-permissions', 'claude', scope), isResumableClaudePermissionMode, atomicWriteFile);
  const ownership = {root: join(canonicalProfile, '.arc-session-owners'), onDiagnostic: (event: unknown) => options.onDiagnostic?.(JSON.stringify(event))};
  const references = new SessionReferenceStore(options.referenceDirectory ?? join(homedir(), '.agent-remote-control', 'session-references', 'claude', scope), 'claude');
  // Claude saves a session only with its first message.
  const creations = new SessionCreationStore(options.creationDirectory ?? join(homedir(), '.agent-remote-control', 'session-creations', 'claude', scope), 'claude', atomicWriteFile);
  // A Side's creation record is its source reference; any other session created here has one in the creation store.
  const creationHandles = { get: async (sessionId: string) => (await references.get(sessionId))?.handle ?? await creations.get(sessionId) };
  const provider = new ClaudeAgentProvider({ executable, env, restrictedNative: options.restrictedNative, requestTimeoutMs: options.requestTimeoutMs, onDiagnostic: options.onDiagnostic, permissionModes, creationHandles });
  return { nativePermissionControl: true, nativeVersion: version, nativeExecutable: executable, adapter: provider, directory: createClaudeSessionDirectory(provider, options.workspaces ?? [], ownership, references, creations) };
}
