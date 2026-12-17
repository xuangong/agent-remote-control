import { readTerminalCounters } from './terminal-counters.js';
import { CodexSessionTakeover } from './session-takeover.js';
import { codexBehaviour } from './behaviour.js';
import { preparePromptEdit, verifyPromptEditBranch, type CodexPromptEditTarget } from './prompt-edit.js';
import type { AgentNativePrefixCapability, AgentSessionExtensions, AgentSessionResumeOptions, AgentHistoryQuery, AgentHistoryPage, AgentNativeTimelineFollow } from '@orchardworks/agent-provider-sdk';
import { readSessionHistoryPage } from './reference-history.js';
import { followCodexNativeTimeline } from './native-timeline.js';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import type {
  AgentPersistenceHandle,
  AgentProviderAdapter,
  AgentProviderDescriptor,
  AgentSession,
  AgentSessionConfig,
} from '@orchardworks/agent-provider-sdk';

import { AgentRuntimeError } from '@orchardworks/agent-provider-sdk';

import { CodexAppServerTransport, CodexTransportUnavailableError, CodexRequestTimeoutError, CodexAppServerRpcError } from './app-server-transport.js';
import { isRecord, readString, spawnCodexAppServer } from './native.js';
import { CodexAppServerSession } from './session.js';
import { installCodexSkills } from './host-access.js';
import { initializeCodexTransport } from './initialize.js';
import { readCodexSessionPage, readCodexThreadSummary, type CodexSessionListOptions, type CodexSessionPage, type CodexSessionSummary } from './catalog.js';
import type { CodexSharedRecoveryPlan, CodexSharedRecoverySettings } from './shared-recovery.js';
import { CodexToolBridge } from './tool-bridge.js';
import { windowsCodexSharedEndpoint } from './platform/windows/daemon.js';
import { sessionLookupError } from './session-lookup-error.js';
import { CodexProviderNativeEvidence, codexEvidenceAuthority, codexEvidenceJson } from './native-evidence.js';

export interface CodexAppServerProviderOptions {
  executable?: string;
  /** Shared mode attaches to a native local WebSocket; disposing it never stops the daemon. */
  connectionMode?: 'private' | 'shared';
  socketPath?: string;
  restrictedNative?: boolean;
  env?: NodeJS.ProcessEnv;
  requestTimeoutMs?: number;
  /** How long the connection the follows share stays open with no follow using it; 30 s when absent. */
  followIdleMs?: number;
  collaborationMode?: 'plan';
  onDiagnostic?: (line: string) => void;
  sharedRecovery?: CodexSharedRecoverySettings;
  spawn?: (context: { cwd?: string }) => ChildProcessWithoutNullStreams | Promise<ChildProcessWithoutNullStreams>;
  /** False leaves the Codex home's skills alone: sessions then see only the skills the user installed. */
  userSkills?: boolean;
}

export class CodexAppServerProvider implements AgentProviderAdapter {
  /** Every timeline observation carries an item identity equal live and in a reread (`src/journal-recording.local.test.ts` records it against the real CLI). */
  readonly journal = { itemIdentity: 1 as const };
  /** Native thread/start creates a nonempty UUID. An injected producer has no declared bound. */
  get createdSessionIdMaxLength(): number | undefined { return this.options.spawn ? undefined : 36; }
  get nativePrefix(): AgentNativePrefixCapability | undefined {
    const bound = this.createdSessionIdMaxLength;
    if (bound === undefined) return undefined;
    return {
      createdSessionIdMaxLength: bound,
      validate: target => this.validatePromptEdit(target),
      create: (target, extensions, checkpoint) => {
        if (typeof checkpoint !== 'function') return Promise.reject(new Error('Native prefix creation requires a checkpoint.'));
        return this.createPromptEditPrefix(target, extensions, checkpoint);
      },
      verify: (target, handle) => this.verifyPromptEditBranch(target, handle),
    };
  }
  readonly nativeEvidence: CodexProviderNativeEvidence;
  readonly descriptor: AgentProviderDescriptor;

  private readonly takeover: CodexSessionTakeover;
  private readonly sessions = new Set<CodexAppServerSession>();
  /** Offers threads started without the Host's tool namespaces those namespaces on resume. */
  private readonly toolBridge = new CodexToolBridge();
  private readonly skillsReloaded = new Set<string>();

  constructor(private readonly options: CodexAppServerProviderOptions = {}) {
    this.options = { ...options };
    this.descriptor = {
      sessionExtensions: { instructions: true, tools: true, toolNamespaces: 'creation' },
      sessionAccess: { readOnly: true },
      sessionHostAccess: true,
      sessionGoals: { native: true, origins: ['user', 'automatic'] },
      providerId: 'codex',
      displayName: 'Codex',
      behaviour: codexBehaviour(options.connectionMode),
    };
    this.takeover = new CodexSessionTakeover(options.env?.CODEX_HOME ?? process.env.CODEX_HOME ?? join(homedir(), '.codex'), undefined, options.onDiagnostic);
    if (options.connectionMode !== undefined && !['private', 'shared'].includes(options.connectionMode)) throw new Error('Codex connection mode must be private or shared.');
    if (options.socketPath !== undefined && (options.connectionMode !== 'shared' || !isAbsolute(options.socketPath))) {
      throw new Error('Codex socket path requires shared mode and an absolute local path.');
    }
    if (options.connectionMode === 'shared' && options.restrictedNative) {
      throw new Error('Shared Codex uses the native daemon permissions. Explicit local trusted control is required; per-client sandbox restrictions cannot be enforced.');
    }
    if (options.connectionMode === 'shared' && options.spawn) throw new Error('Shared Codex cannot also spawn a private runtime.');
    if (process.platform === 'win32' && options.connectionMode === 'shared' && options.socketPath) throw new Error('Windows shared Codex selects its daemon through CODEX_HOME; remove the Unix socket override.');
    this.nativeEvidence = new CodexProviderNativeEvidence({
      authority: codexEvidenceAuthority(options.env?.CODEX_HOME ?? process.env.CODEX_HOME ?? join(homedir(), '.codex')),
      allowed: () => !options.restrictedNative,
      transport: cwd => this.createTransport(cwd),
      diagnostic: error => options.onDiagnostic?.(JSON.stringify({ event: 'codex_empty_creation_failed',
        message: error instanceof Error ? error.message : String(error) })),
      sourceSettings: async id => {
        for (const session of this.sessions) { const settings = await session.nativeEvidenceSourceSettings(id); if (settings) return settings; }
        return undefined;
      },
    });
  }

  async inspectSessionOwner(nativeSessionId: string): Promise<{generation: string} | undefined> {
    return this.options.connectionMode === 'shared' ? this.takeover.inspect(nativeSessionId) : undefined;
  }

  async releaseSessionOwner(nativeSessionId: string, generation: string): Promise<void> {
    if (this.options.connectionMode !== 'shared') throw new Error('Codex takeover requires a shared destination.');
    await this.takeover.release(nativeSessionId, generation);
  }

  async listSessions(options: CodexSessionListOptions = {}): Promise<CodexSessionPage> {
    const limit = options.limit ?? 100;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Codex catalog limit must be between 1 and 100.');
    const transport = await this.createTransport();
    try {
      await initializeCodexTransport(transport);
      return readCodexSessionPage(await transport.request('thread/list', {
        limit, ...(options.cursor ? { cursor: options.cursor } : {}),
        sortKey: 'updated_at', modelProviders: [], sourceKinds: ['cli', 'vscode', 'appServer'], archived: false,
      }));
    } catch (error) { throw runtimeError(error, this.options.connectionMode === 'shared'); } finally { await transport.dispose(); }
  }

  /** One session's catalog summary, read from its own metadata so that no catalog listing is needed. */
  async readSessionSummary(nativeSessionId: string): Promise<CodexSessionSummary | undefined> {
    const transport = await this.createTransport();
    try {
      await initializeCodexTransport(transport);
      const response = await transport.request('thread/read', { threadId: nativeSessionId, includeTurns: false })
        .catch(error => { throw sessionLookupError(error, nativeSessionId, 'thread/read'); });
      if (!isRecord(response) || !isRecord(response.thread) || response.thread.id !== nativeSessionId) throw new Error('Native session metadata is unavailable.');
      return readCodexThreadSummary(response.thread, 'thread/read');
    } catch (error) { throw runtimeError(error, this.options.connectionMode === 'shared'); }
    finally { await transport.dispose(); }
  }

  async readTurnCounters(nativeSessionId: string, endingAt?: string) {
    const transport = await this.createTransport();
    try {
      await initializeCodexTransport(transport);
      const result = await transport.request('thread/read', { threadId: nativeSessionId, includeTurns: false });
      if (!isRecord(result) || !isRecord(result.thread) || result.thread.id !== nativeSessionId) return;
      const path = readString(result.thread.path);
      if (path && isAbsolute(path)) return await readTerminalCounters(path, nativeSessionId, endingAt);
    } finally { await transport.dispose(); }
  }

  async readSessionTitle(nativeSessionId: string): Promise<string | undefined> {
    const transport = await this.createTransport();
    try {
      await initializeCodexTransport(transport);
      const response = await transport.request('thread/read', { threadId: nativeSessionId, includeTurns: false })
        .catch(error => { throw sessionLookupError(error, nativeSessionId, 'thread/read'); });
      if (!isRecord(response) || !isRecord(response.thread) || response.thread.id !== nativeSessionId) throw new Error('Native session metadata is unavailable.');
      return readString(response.thread.name);
    } catch (error) { throw runtimeError(error, this.options.connectionMode === 'shared'); }
    finally { await transport.dispose(); }
  }

  async renameSession(nativeSessionId: string, title: string): Promise<string> {
    const name = title.trim();
    if (!name || name.length > 512 || /[\u0000-\u001f\u007f]/.test(name)) throw new Error('Enter a session name of up to 512 characters.');
    const transport = await this.createTransport();
    try {
      await initializeCodexTransport(transport);
      await transport.request('thread/name/set', { threadId: nativeSessionId, name });
      const response = await transport.request('thread/read', { threadId: nativeSessionId, includeTurns: false });
      if (!isRecord(response) || !isRecord(response.thread) || response.thread.id !== nativeSessionId || !readString(response.thread.name)) {
        throw new Error('The native session name could not be confirmed. Refresh before retrying.');
      }
      return response.thread.name as string;
    } catch (error) { throw runtimeError(error, this.options.connectionMode === 'shared'); }
    finally { await transport.dispose(); }
  }

  async createSession(config: AgentSessionConfig): Promise<AgentSession> {
    const transport = await this.createTransport(config.cwd);
    try {
      const session = await CodexAppServerSession.create(transport, config, this.options.collaborationMode, this.options.env?.CODEX_HOME, this.options.restrictedNative,
        this.sharedRecoveryPlan(config.cwd), this.skillPreparation(config.hostAccess?.skills, config.cwd));
      this.sessions.add(session);
      session.onRuntimeClosed(() => this.sessions.delete(session));
      return session;
    } catch (error) {
      await transport.dispose();
      throw runtimeError(error, this.options.connectionMode === 'shared');
    }
  }

  async resumeSession(handle: AgentPersistenceHandle, extensions: AgentSessionExtensions = {}, options: AgentSessionResumeOptions = {}): Promise<AgentSession> {
    const metadata: unknown = JSON.parse(handle.opaque);
    if (isRecord(metadata) && 'nativeEvidenceAuthority' in metadata && codexEvidenceJson(metadata.nativeEvidenceAuthority) !== codexEvidenceJson(
      codexEvidenceAuthority(this.options.env?.CODEX_HOME ?? process.env.CODEX_HOME ?? join(homedir(), '.codex')))) {
      throw new Error('Codex successor belongs to a different native profile.');
    }
    const cwd = readPersistenceCwd(handle.opaque);
    const transport = await this.createTransport(cwd);
    try {
      const session = await CodexAppServerSession.resume(transport, handle, this.options.collaborationMode, this.options.env?.CODEX_HOME, this.options.restrictedNative,
        this.sharedRecoveryPlan(cwd), extensions, this.toolBridge, options.hostAccess, this.skillPreparation(options.hostAccess?.skills, cwd));
      this.sessions.add(session);
      session.onRuntimeClosed(() => this.sessions.delete(session));
      return session;
    } catch (error) {
      await transport.dispose();
      throw runtimeError(error, this.options.connectionMode === 'shared');
    }
  }

  /**
   * Installs the Host's skills at each session start (a skill of the account's library may have changed), then makes the runtime read its
   * skills again once per workspace, and in every workspace again after an install changed something: Codex caches its skill list, so a
   * skill installed while it runs, or before it last read that workspace, would stay invisible.
   */
  private skillPreparation(skills: string | undefined, cwd: string | undefined) {
    if (!skills || this.options.userSkills === false) return undefined;
    return async (transport: CodexAppServerTransport) => {
      const changed = await installCodexSkills(skills, this.options.env?.CODEX_HOME ?? process.env.CODEX_HOME ?? join(homedir(), '.codex'))
        .catch(error => { this.options.onDiagnostic?.(JSON.stringify({ event: 'codex_skills_unavailable', message: error instanceof Error ? error.message.slice(0, 200) : 'unknown' })); return false; });
      if (changed) this.skillsReloaded.clear();
      const workspace = cwd ?? '';
      if (this.skillsReloaded.has(workspace)) return;
      this.skillsReloaded.add(workspace);
      await transport.request('skills/list', { ...(cwd ? { cwds: [cwd] } : {}), forceReload: true }).catch(() => undefined);
    };
  }

  async validatePromptEdit(target: CodexPromptEditTarget): Promise<void> {
    const transport = await this.createTransport();
    try { await initializeCodexTransport(transport); await preparePromptEdit(transport, target); }
    catch (error) {
      const mapped = promptEditReadError(error, this.options.connectionMode === 'shared');
      if (mapped instanceof AgentRuntimeError) throw mapped;
      if (error instanceof CodexAppServerRpcError) throw new Error('Codex could not verify this prompt. Check the Controller log and reload the source conversation.');
      throw error;
    }
    finally { await transport.dispose(); }
  }

  async forkSession(nativeSessionId: string): Promise<AgentSession> {
    const transport = await this.createTransport();
    try {
      const session = await CodexAppServerSession.forkSession(transport, nativeSessionId, this.options.env?.CODEX_HOME,
        this.options.restrictedNative, this.sharedRecoveryPlan());
      this.sessions.add(session);
      session.onRuntimeClosed(() => this.sessions.delete(session));
      return session;
    } catch (error) {
      await transport.dispose();
      throw runtimeError(error, this.options.connectionMode === 'shared');
    }
  }

  /** Non-durable convenience fork. Host succession uses nativePrefix.create. */
  async forkForPromptEdit(target: CodexPromptEditTarget, extensions: AgentSessionExtensions = {}): Promise<AgentSession> {
    return this.createPromptEditPrefix(target, extensions);
  }

  private async createPromptEditPrefix(target: CodexPromptEditTarget, extensions: AgentSessionExtensions = {}, candidateKnown?: (handle: AgentPersistenceHandle) => Promise<void>): Promise<AgentSession> {
    const transport = await this.createTransport();
    let candidateReturned = false;
    try {
      const session = await CodexAppServerSession.forkForPromptEdit(transport, target, this.options.env?.CODEX_HOME,
        this.options.restrictedNative, this.sharedRecoveryPlan(), extensions, async handle => { candidateReturned = true; await candidateKnown?.(handle); });
      this.sessions.add(session);
      session.onRuntimeClosed(() => this.sessions.delete(session));
      return session;
    } catch (error) {
      await transport.dispose();
      throw candidateReturned ? promptEditReadError(error, this.options.connectionMode === 'shared') : runtimeError(error, this.options.connectionMode === 'shared');
    }
  }

  async verifyPromptEditBranch(target: CodexPromptEditTarget, handle: AgentPersistenceHandle): Promise<void> {
    const transport = await this.createTransport();
    try { await initializeCodexTransport(transport); await verifyPromptEditBranch(transport, target, handle); }
    catch (error) { throw promptEditReadError(error, this.options.connectionMode === 'shared'); }
    finally { await transport.dispose(); }
  }

  async readSessionWorkspace(nativeSessionId: string): Promise<string | undefined> {
    const transport = await this.createTransport();
    try {
      await initializeCodexTransport(transport);
      const response = await transport.request('thread/read', { threadId: nativeSessionId, includeTurns: false })
        .catch(error => { throw sessionLookupError(error, nativeSessionId, 'thread/read'); });
      if (!isRecord(response) || !isRecord(response.thread) || response.thread.id !== nativeSessionId) throw new Error('Source session metadata is unavailable.');
      return readString(response.thread.cwd);
    } catch (error) { throw runtimeError(error, this.options.connectionMode === 'shared'); } finally { await transport.dispose(); }
  }

  async readSessionHistory(nativeSessionId: string, query: AgentHistoryQuery): Promise<AgentHistoryPage> {
    const transport = await this.createTransport();
    try {
      await initializeCodexTransport(transport);
      return await readSessionHistoryPage(transport, nativeSessionId, query);
    } catch (error) { throw runtimeError(error, this.options.connectionMode === 'shared'); } finally { await transport.dispose(); }
  }

  /** The one connection the follows share: made by the first follow, kept while follows come, closed after `followIdleMs` without one. */
  private follower?: { transport: Promise<CodexAppServerTransport>; busy: number; idle?: ReturnType<typeof setTimeout> };

  /**
   * The turns of the thread finished since the cursor, read from the app-server without resuming the thread or starting a turn; see
   * `followCodexNativeTimeline`. Every follow of the provider uses one connection (the shared app-server's socket, or one app-server process
   * of its own), so a follow with nothing new costs a request or two and never a process.
   */
  async followNativeTimeline(nativeSessionId: string, options: { cursor?: string; maxBytes?: number; fromStart?: true } = {}): Promise<AgentNativeTimelineFollow> {
    const follower = this.follower ??= { transport: this.createTransport().then(async transport => {
      try { await initializeCodexTransport(transport); return transport; } catch (error) { await transport.dispose(); throw error; }
    }), busy: 0 };
    clearTimeout(follower.idle); follower.idle = undefined;
    follower.busy++;
    try {
      const transport = await follower.transport;
      return await followCodexNativeTimeline(transport, nativeSessionId, options);
    } catch (error) {
      // A server that answered is still there; anything else leaves a connection that may be dead, so the next follow makes a new one.
      if (!(error instanceof CodexAppServerRpcError)) await this.closeFollower(follower);
      throw runtimeError(error, this.options.connectionMode === 'shared');
    } finally {
      follower.busy--;
      if (follower.busy === 0 && this.follower === follower) {
        follower.idle = setTimeout(() => { void this.closeFollower(follower); }, this.options.followIdleMs ?? 30_000);
        follower.idle.unref?.();
      }
    }
  }

  private async closeFollower(follower: NonNullable<CodexAppServerProvider['follower']>): Promise<void> {
    if (this.follower === follower) this.follower = undefined;
    clearTimeout(follower.idle);
    await follower.transport.then(transport => transport.dispose(), () => undefined);
  }

  canReleaseSession(nativeSessionId: string): boolean {
    return this.options.connectionMode === 'shared'
      && [...this.sessions].some(session => session.canReleaseIdle(nativeSessionId));
  }

  async reconcileIdleSession(nativeSessionId: string): Promise<boolean> {
    if (this.options.connectionMode !== 'shared') return false;
    for (const session of this.sessions) {
      if (await session.reconcileIdle(nativeSessionId)) return true;
    }
    return false;
  }

  async openChildSession(parentNativeSessionId: string, childNativeSessionId: string): Promise<AgentSession> {
    const owners = [...this.sessions].filter((session) => session.hasNativeChild(parentNativeSessionId, childNativeSessionId));
    if (owners.length > 1) throw new Error('Codex native child ownership is ambiguous across loaded runtimes');
    if (owners[0]) return owners[0].openChildSession(parentNativeSessionId, childNativeSessionId);
    if ([...this.sessions].some((session) => session.hasNativeThread(parentNativeSessionId))) throw new Error('Codex session is not a direct child of the loaded parent');
    throw new Error('Codex parent session is not loaded');
  }

  private async createTransport(cwd?: string): Promise<CodexAppServerTransport> {
    if (this.options.connectionMode === 'shared') {
      const home = this.options.env?.CODEX_HOME ?? process.env.CODEX_HOME ?? join(homedir(), '.codex');
      if (process.platform === 'win32') {
        return windowsCodexSharedEndpoint(home).then(({ url, token }) => CodexAppServerTransport.connectSharedWebSocket(url, token, {
          requestTimeoutMs: this.options.requestTimeoutMs, onDiagnostic: this.options.onDiagnostic,
        })).catch(error => { throw runtimeError(error, true); });
      }
      return CodexAppServerTransport.connectShared(this.options.socketPath ?? join(home, 'app-server-control', 'app-server-control.sock'), {
        requestTimeoutMs: this.options.requestTimeoutMs, onDiagnostic: this.options.onDiagnostic,
      }).catch(error => { throw runtimeError(error, this.options.connectionMode === 'shared'); });
    }
    const child = this.options.spawn
      ? await this.options.spawn({ cwd })
      : spawnCodexAppServer({
          executable: this.options.executable,
          cwd,
          env: this.options.env,
        });
    return new CodexAppServerTransport(child, {
      requestTimeoutMs: this.options.requestTimeoutMs,
      onDiagnostic: this.options.onDiagnostic,
    });
  }

  private sharedRecoveryPlan(cwd?: string): CodexSharedRecoveryPlan | undefined {
    if (this.options.connectionMode !== 'shared') return undefined;
    return { connect: () => this.createTransport(cwd), settings: this.options.sharedRecovery };
  }
}

function readPersistenceCwd(opaque: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(opaque);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      && typeof (parsed as { cwd?: unknown }).cwd === 'string'
      ? (parsed as { cwd: string }).cwd
      : undefined;
  } catch {
    return undefined;
  }
}

function promptEditReadError(error: unknown, shared: boolean): unknown {
  const mapped = runtimeError(error, shared);
  if (mapped === error && error instanceof CodexAppServerRpcError && error.code === -32603) {
    return new AgentRuntimeError('native_runtime_unavailable', 'Codex native prefix read is temporarily unavailable. Retry reading the saved session after the runtime recovers.');
  }
  return mapped;
}

function runtimeError(error: unknown, shared: boolean): unknown {
  // Only a native RPC response identifies exhaustion inside the shared daemon.
  // Local socket/Controller errors and private runtimes must not suggest restarting it.
  if (shared && error instanceof CodexAppServerRpcError
    && (error.code === 'EMFILE' || /\btoo many open files\b|\bEMFILE\b|\bos error 24\b/i.test(error.message))) {
    return new AgentRuntimeError('native_file_limit',
      'The shared Codex daemon reached its file descriptor limit. Consider restarting it on the Host computer after checking active work. All sessions connected to that daemon will disconnect, and running work may be interrupted.');
  }
  if (error instanceof CodexTransportUnavailableError) return new AgentRuntimeError('native_runtime_unavailable',
    'The Codex runtime connection is unavailable. Check the local daemon configuration, or run agent-remote-controller codex daemon start on the Host with the matching CODEX_HOME, then retry.');
  if (error instanceof CodexRequestTimeoutError) {
    if (error.method === 'thread/resume') return new AgentRuntimeError('native_resume_timeout',
      'Codex did not finish resuming the session before the native request deadline. Check the Controller log, then reopen the session.');
    if (['thread/read', 'thread/turns/list', 'thread/items/list'].includes(error.method)) return new AgentRuntimeError('native_history_timeout',
      'Codex did not finish reading session history before the native request deadline. Check the Controller log, then reopen the session.');
    return new AgentRuntimeError('native_request_timeout', 'Codex did not answer a native request before its deadline. Check the Controller log and try again.');
  }
  return error;
}
