import { basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import type { AgentNativeTimelineFollow, AgentHistoryPage, AgentHistoryQuery, AgentNativePrefixCapability, AgentNativePrefixTarget, AgentPersistenceHandle, AgentProviderAdapter, AgentSession, AgentSessionConfig, AgentSessionExtensions, AgentSessionResumeOptions, AgentProviderNativeEvidence } from '@orchardworks/agent-provider-sdk';
import { createClaudeCatalog, type ClaudeCatalog } from './catalog.js';
import { ClaudeShutdownError, ClaudeAgentSession, type ClaudeSessionConfig, type ClaudeSessionOptions } from './session.js';
import { isResumableClaudePermissionMode, type ResumableClaudePermissionMode } from './permission-modes.js';
import { record } from './projector.js';
import { ClaudeTimelineError } from './history-timeline.js';
import { followClaudeTranscript } from './transcript-follow.js';
import { claudeBehaviour } from './behaviour.js';
import { closeWithin } from './native-process.js';
import { claudeWriters, endClaudeWriters, psProcessControl, writersGeneration, type ProcessControl } from './native-writers.js';
import { claudeEmptyHandle, readClaudeEmptyDescriptor, claudeEvidenceReject, validClaudeId } from './native-evidence.js';

export interface ClaudeSessionSummary {
  nativeSessionId: string;
  providerId: string;
  title: string;
  workspace?: string;
  createdAt: string;
  updatedAt: string;
  state: 'idle' | 'running' | 'waiting' | 'unknown' | 'unavailable';
}
/** The handles the Host kept from the creation of the sessions it created. */
export interface ClaudeCreationHandles { get(sessionId: string): Promise<AgentPersistenceHandle | undefined> }
export interface ClaudeAgentProviderOptions extends ClaudeSessionOptions { catalog?: ClaudeCatalog;
  /** A session that saved no mode starts in the mode it was created in; the opened session then saves it. */
  creationHandles?: ClaudeCreationHandles; /** The process list and signalling used to find terminals running the session; defaults to `ps`. */ processes?: ProcessControl }

export class ClaudeAgentProvider implements AgentProviderAdapter {
  /** Every timeline observation carries an item identity equal live and in a reread (`src/journal-recording.local.test.ts` records it against the real CLI). */
  readonly journal = { itemIdentity: 1 as const };
  /** Ordinary create supplies a nonempty UUID; this does not bound resume, fork, or history. */
  readonly createdSessionIdMaxLength: number = 36;
  readonly descriptor = { providerId: 'claude', displayName: 'Claude Code', sessionExtensions: { instructions: true, tools: true, toolNamespaces: 'live' as const }, sessionAccess: { readOnly: true as const },
    sessionHostAccess: true as const, behaviour: claudeBehaviour };
  readonly nativeEvidence: AgentProviderNativeEvidence = {
    availability: () => ({ status: 'configured', version: 2 }),
    createEmpty: async config => {
      if (!validClaudeId(config.sessionId)) claudeEvidenceReject('native_evidence_invalid');
      const cwd = await workspace(config.cwd);
      if (this.sessions.has(config.sessionId) || this.loading.has(config.sessionId) || await this.catalog.info(config.sessionId)) claudeEvidenceReject('native_evidence_identity_unusable');
      const source = config.selectionSourceSessionId ? this.sessions.get(config.selectionSourceSessionId) : undefined;
      if (config.selectionSourceSessionId && !source) claudeEvidenceReject('native_evidence_unavailable');
      const selections = source?.selectionConfig() ?? {};
      return { status: 'created', handle: claudeEmptyHandle({ ...selections, sessionId: config.sessionId, cwd }, this.options) };
    },
  };
  /**
   * Codex semantics: a branch holds the conversation before the selected prompt, the original is unchanged,
   * and files are not reverted. Available only with a catalog that can read and fork native transcripts.
   */
  get nativePrefix(): AgentNativePrefixCapability | undefined {
    if (!this.catalog.promptEdit) return undefined;
    return {
      createdSessionIdMaxLength: this.createdSessionIdMaxLength,
      validate: target => this.validatePromptEdit(target),
      create: (target, extensions, checkpoint) => {
        if (typeof checkpoint !== 'function') return Promise.reject(new Error('Native prefix creation requires a checkpoint.'));
        return this.createPromptEditPrefix(target, extensions, checkpoint);
      },
      verify: (target, handle) => this.verifyPromptEditBranch(target, handle),
    };
  }
  private readonly catalog: ClaudeCatalog;
  private readonly sessions = new Map<string, ClaudeAgentSession>();
  private readonly loading = new Set<string>();
  constructor(private readonly options: ClaudeAgentProviderOptions = {}) {
    this.catalog = options.catalog ?? createClaudeCatalog(options.env ?? {}, options.requestTimeoutMs ?? 15_000);
  }

  async readSessionTitle(sessionId: string): Promise<string | undefined> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) throw new Error('Invalid Claude session identity.');
    const info = await this.catalog.info(sessionId);
    return info?.customTitle || info?.summary || info?.firstPrompt;
  }

  async readSessionHistory(sessionId: string, query: AgentHistoryQuery): Promise<AgentHistoryPage> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) throw new Error('Invalid Claude session identity.');
    if (!this.catalog.history) throw new Error('Claude source history is unsupported by this catalog.');
    return this.catalog.history(sessionId, query);
  }

  /**
   * The complete items written to the session's transcript since the cursor, as a reread of the resumed session gives them; see
   * `followClaudeTranscript`. The transcript file is read in place: no Claude Code process starts and no catalog process runs.
   */
  async followNativeTimeline(sessionId: string, options: { cursor?: string; maxBytes?: number; fromStart?: true } = {}): Promise<AgentNativeTimelineFollow> {
    if (!validClaudeId(sessionId)) throw new ClaudeTimelineError('Invalid Claude session identity.');
    const file = await this.catalog.transcript?.(sessionId);
    if (!file) throw new ClaudeTimelineError('Claude native session is unavailable.');
    try { return await followClaudeTranscript(file, sessionId, options, this.options.onDiagnostic); } finally { await file.close(); }
  }

  async renameSession(sessionId: string, title: string): Promise<string> {
    const name = title.trim();
    if (!name || name.length > 512 || /[\u0000-\u001f\u007f]/.test(name)) throw new Error('Enter a session name of up to 512 characters.');
    const current = await this.readSessionTitle(sessionId);
    if (current === name) return name;
    if (!this.catalog.rename) throw new Error('Native Claude session renaming is unavailable.');
    await this.catalog.rename(sessionId, name);
    if (await this.readSessionTitle(sessionId) !== name) throw new Error('The native session name could not be confirmed. Refresh before retrying.');
    return name;
  }

  /** Whether a loaded session is quiet, when this process last wrote to it, and the transcript records it holds. */
  sessionState(sessionId: string): { quiet: boolean; writtenAt: number; records: readonly string[] } | undefined { return this.sessions.get(sessionId)?.nativeState(); }

  /** The conversation records of a session's transcript as a resume reads them, newest last; undefined when it cannot be read. */
  async sessionTranscript(sessionId: string): Promise<readonly string[] | undefined> {
    return this.catalog.records?.(sessionId).catch(() => undefined);
  }

  /** The native update time of a session's transcript. */
  async sessionNativeUpdatedAt(sessionId: string): Promise<number | undefined> {
    const info = await this.catalog.info(sessionId).catch(() => undefined);
    return typeof info?.lastModified === 'number' ? info.lastModified : undefined;
  }

  async listSessions(): Promise<ClaudeSessionSummary[]> {
    // Persisted SDK metadata does not describe an external query's current activity.
    return (await this.catalog.list()).map((entry) => ({ nativeSessionId: entry.sessionId, providerId: 'claude',
      title: entry.customTitle || entry.summary || entry.firstPrompt || 'Claude session', ...(entry.cwd ? { workspace: entry.cwd } : {}),
      createdAt: new Date(entry.createdAt ?? entry.lastModified).toISOString(), updatedAt: new Date(entry.lastModified).toISOString(), state: 'unknown' }));
  }

  async sessionWorkspace(sessionId: string, handle?: AgentPersistenceHandle): Promise<string | undefined> {
    if (handle && (handle.providerId !== 'claude' || handle.sessionId !== sessionId)) claudeEvidenceReject('native_evidence_invalid');
    const descriptor = handle ? readClaudeEmptyDescriptor(handle, this.options) : undefined;
    const session = this.sessions.get(sessionId);
    // A session without a transcript yet takes its workspace from the creation handle the Host saved.
    return session ? (await session.runtimeInfo()).cwd : (await this.catalog.info(sessionId))?.cwd ?? descriptor?.cwd ?? (handle && !descriptor ? readConfig(handle.opaque).cwd : undefined);
  }

  async releaseSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) await session.release();
  }

  /**
   * Ends the Claude Code process this provider started for the session: SIGTERM, then SIGKILL after `graceMs`. The runtime goes with its process: what is left of its
   * shutdown is finished within a bound and the session is forgotten, so it can be loaded again from its transcript.
   */
  async terminateSession(sessionId: string, graceMs: number): Promise<'exited' | 'terminated' | 'killed'> {
    const session = this.sessions.get(sessionId);
    if (!session) return 'exited';
    const outcome = await session.terminate(graceMs);
    await closeWithin(() => session.dispose(), 3000);
    if (this.sessions.get(sessionId) === session) this.sessions.delete(sessionId);
    return outcome;
  }

  private writerSelf() {
    return { uid: process.getuid?.() ?? -1, pid: process.pid, ownPids: new Set([...this.sessions.values()].flatMap(session => session.processId ?? [])) };
  }
  /** The processes outside this Controller that run Claude Code on the session (a plain `claude --resume`), named by a generation; undefined when there are none. */
  async nativeWriters(sessionId: string): Promise<{ generation: string; description: string } | undefined> {
    if (!validClaudeId(sessionId)) return undefined;
    const writers = claudeWriters(sessionId, await (this.options.processes ?? psProcessControl()).list(), this.writerSelf());
    return writers.length ? { generation: writersGeneration(writers),
      description: writers.length === 1 ? `a Claude Code terminal, process ${writers[0]!.pid}` : `${writers.length} Claude Code terminals, processes ${writers.map(writer => writer.pid).join(', ')}` } : undefined;
  }
  /**
   * What an incident record says of the session's native process, its children and the other processes writing the session: pids, ages and program
   * names only, never arguments or environment.
   */
  async incidentFacts(sessionId: string): Promise<{ process?: { alive: boolean; pid?: number; ageMs?: number; exitCode?: number; signal?: string; children: Array<{ pid: number; command: string }> };
    writers: Array<{ pid: number; ageMs?: number; command: string }> }> {
    const list = await (this.options.processes ?? psProcessControl()).list().catch(() => []);
    const facts = this.sessions.get(sessionId)?.processFacts;
    const name = (entry: { args: readonly string[] }) => basename(entry.args[0] ?? 'unknown');
    const age = (startedAt: string) => { const at = Date.parse(startedAt); return Number.isFinite(at) ? Math.max(0, Date.now() - at) : undefined; };
    const process = facts ? { alive: facts.alive, ...(facts.pid === undefined ? {} : { pid: facts.pid }), ...(facts.startedAt === undefined ? {} : { ageMs: Math.max(0, Date.now() - facts.startedAt) }),
      ...(facts.exitCode === undefined ? {} : { exitCode: facts.exitCode }), ...(facts.signal ? { signal: facts.signal } : {}),
      children: facts.pid === undefined ? [] : list.filter(entry => entry.ppid === facts.pid).slice(0, 20).map(entry => ({ pid: entry.pid, command: name(entry) })) } : undefined;
    const writers = validClaudeId(sessionId) ? claudeWriters(sessionId, list, this.writerSelf()).slice(0, 20).map(entry => ({ pid: entry.pid, ...(age(entry.startedAt) === undefined ? {} : { ageMs: age(entry.startedAt) }), command: 'claude' })) : [];
    return { ...(process ? { process } : {}), writers };
  }
  /** Ends the processes `nativeWriters` named, SIGTERM then SIGKILL after `graceMs`; never any other process. */
  async endNativeWriters(sessionId: string, generation: string, graceMs: number): Promise<void> {
    await endClaudeWriters(sessionId, generation, this.options.processes ?? psProcessControl(), this.writerSelf(), graceMs);
  }

  async cleanupFailedSession(sessionId: string): Promise<void> {
    await this.releaseSession(sessionId);
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.sessions.values()].map(session => session.dispose()));
  }

  async createSession(config: AgentSessionConfig): Promise<AgentSession> {
    const sessionId = randomUUID();
    let session: ClaudeAgentSession | undefined;
    try {
      session = await ClaudeAgentSession.open({ ...config, sessionId, cwd: await workspace(config.cwd) },
        { ...this.options, catalog: this.catalog, onDispose: () => {
          if (session && this.sessions.get(sessionId) === session) this.sessions.delete(sessionId);
        } });
    } catch (error) {
      if (error instanceof ClaudeShutdownError) { session = error.session; this.sessions.set(sessionId, session); }
      throw error;
    }
    this.sessions.set(sessionId, session);
    return session;
  }

  async resumeSession(handle: AgentPersistenceHandle, extensions: AgentSessionExtensions = {}, resumeOptions: AgentSessionResumeOptions = {}): Promise<AgentSession> {
    if (handle.providerId !== 'claude') throw new Error('Claude persistence provider does not match.');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(handle.sessionId)) throw new Error('Invalid Claude session identity.');
    const sessionId = handle.sessionId;
    if (this.sessions.has(sessionId) || this.loading.has(sessionId)) throw new Error('Claude session is already loaded.');
    this.loading.add(sessionId);
    let session: ClaudeAgentSession | undefined;
    try {
      const descriptor = readClaudeEmptyDescriptor(handle, this.options);
      const info = await this.catalog.info(sessionId);
      // Claude writes a transcript only with the first message. A caller that knows no input was sent, such as
      // a Side created on this Host and never used, may reopen the session empty from its creation handle.
      // A creation handle must name the session: an empty descriptor, or Claude's own persistence handle.
      if (!info && (resumeOptions.initializeEmpty !== true || !descriptor && createdSessionId(handle.opaque) !== sessionId)) throw new Error('Claude native session is unavailable.');
      const stored = descriptor ? { ...descriptor.config } : readConfig(handle.opaque);
      // A handle from a cold open carries no mode; the Host's store keeps the owner's last choice.
      if (stored.permissionMode === undefined) {
        const saved = await this.options.permissionModes?.read(sessionId).catch(() => undefined) ?? await this.creationPermissionMode(sessionId);
        if (saved) stored.permissionMode = saved;
      }
      if (descriptor && info) delete stored.model;
      const cwd = info?.cwd ?? stored.cwd;
      if (descriptor && cwd !== descriptor.cwd) claudeEvidenceReject('native_evidence_stale');
      if (!cwd) throw new Error('Claude session workspace is unavailable.');
      const messages = info ? await (this.catalog.timelineMessages?.(sessionId) ?? this.catalog.messages(sessionId)) : [];
      // Read-only access persists: a session that was read-only stays so whatever its next attachment supplies.
      const access = extensions.access ?? stored.access;
      session = await ClaudeAgentSession.open({ ...stored, ...extensions, ...(access ? { access } : {}), ...(resumeOptions.hostAccess ? { hostAccess: resumeOptions.hostAccess } : {}), sessionId, cwd: await workspace(cwd) },
        { ...this.options, catalog: this.catalog, emptyDescriptor: Boolean(descriptor), restoreNativeModel: Boolean(descriptor && info), onDispose: () => {
          if (session && this.sessions.get(sessionId) === session) this.sessions.delete(sessionId);
        } }, messages, Boolean(info));
      this.sessions.set(sessionId, session);
      return session;
    } catch (error) {
      if (error instanceof ClaudeShutdownError) { session = error.session; this.sessions.set(sessionId, session); }
      throw error;
    } finally { this.loading.delete(sessionId); }
  }

  /** The mode of the session's creation record; a session made before the opened session saved its mode has only this. */
  private async creationPermissionMode(sessionId: string): Promise<ResumableClaudePermissionMode | undefined> {
    try {
      const handle = await this.options.creationHandles?.get(sessionId);
      if (!handle || handle.providerId !== 'claude' || handle.sessionId !== sessionId) return undefined;
      const descriptor = readClaudeEmptyDescriptor(handle, this.options);
      const mode = (descriptor ? descriptor.config : readConfig(handle.opaque)).permissionMode;
      return isResumableClaudePermissionMode(mode) ? mode : undefined;
    } catch { return undefined; }
  }

  async validatePromptEdit(target: AgentNativePrefixTarget): Promise<void> {
    await this.promptEditBoundary(target);
  }

  /** Non-durable convenience fork. Host succession uses nativePrefix.create. */
  async forkForPromptEdit(target: AgentNativePrefixTarget, extensions: AgentSessionExtensions = {}): Promise<AgentSession> {
    return this.createPromptEditPrefix(target, extensions);
  }

  async verifyPromptEditBranch(target: AgentNativePrefixTarget, handle: AgentPersistenceHandle): Promise<void> {
    const promptEdit = this.requirePromptEdit();
    if (handle.providerId !== 'claude' || !validClaudeId(handle.sessionId) || handle.sessionId === target.nativeSessionId) throw new Error('Invalid Claude prompt-edit candidate identity.');
    const stored = readClaudeEmptyDescriptor(handle, this.options)?.config ?? readConfig(handle.opaque);
    const boundary = await promptEdit.inspect(target);
    if (!stored.cwd || await realpath(stored.cwd) !== boundary.cwd) throw new Error('Claude candidate workspace does not match.');
    await promptEdit.verify(target, handle.sessionId);
  }

  private requirePromptEdit() {
    if (!this.catalog.promptEdit) throw new Error('Claude prompt editing is unavailable.');
    return this.catalog.promptEdit;
  }

  /** The transcript decides the boundary; a loaded source must also be quiet, because its next turn would extend it. */
  private async promptEditBoundary(target: AgentNativePrefixTarget) {
    const boundary = await this.requirePromptEdit().inspect(target);
    const source = this.sessions.get(target.nativeSessionId);
    if (source) {
      const readiness = await source.nativeEvidence.inspectReadiness();
      if (!readiness.idle) throw new Error('Wait for Claude to finish before editing a prompt.');
      if (readiness.pendingInputs || readiness.pendingInteractions) throw new Error('Resolve pending Claude questions and queued input before editing a prompt.');
      if (readiness.activeChildren) throw new Error('Wait for Claude background tasks to finish before editing a prompt.');
    }
    return { boundary, selections: source?.selectionConfig() ?? {} };
  }

  private async createPromptEditPrefix(target: AgentNativePrefixTarget, extensions: AgentSessionExtensions = {}, candidateKnown?: (handle: AgentPersistenceHandle) => Promise<void>): Promise<AgentSession> {
    // The Host supplies the branch's system prompt and tools as extensions; only native selections carry over.
    const { selections: { systemPrompt: _systemPrompt, ...selections } } = await this.promptEditBoundary(target);
    const branch = await this.requirePromptEdit().fork(target);
    const config = { ...selections, cwd: branch.cwd };
    if (!branch.sessionId) {
      // Editing the first prompt starts an empty conversation; Claude creates its transcript with the first message.
      const handle = claudeEmptyHandle({ ...config, sessionId: randomUUID() }, this.options);
      await candidateKnown?.(handle);
      return this.resumeSession(handle, extensions, { initializeEmpty: true });
    }
    const handle = { providerId: 'claude', sessionId: branch.sessionId, opaque: JSON.stringify(config) };
    await candidateKnown?.(handle);
    await this.verifyPromptEditBranch(target, handle);
    return this.resumeSession(handle, extensions);
  }

  async openChildSession(parentNativeSessionId: string, nativeSessionId: string): Promise<AgentSession> {
    const parent = this.sessions.get(parentNativeSessionId);
    if (!parent) throw new Error('Claude parent session is not loaded.');
    return parent.openChildSession(nativeSessionId);
  }
}

async function workspace(cwd?: string): Promise<string> {
  const path = await realpath(cwd ?? process.cwd());
  if (!(await stat(path)).isDirectory()) throw new Error('Claude workspace must be a directory.');
  return path;
}
function createdSessionId(opaque: string): string | undefined {
  try { const value: unknown = JSON.parse(opaque); return record(value) && typeof value.sessionId === 'string' ? value.sessionId : undefined; }
  catch { return undefined; }
}
function readConfig(opaque: string): Partial<ClaudeSessionConfig> {
  let value: unknown;
  try { value = JSON.parse(opaque); } catch { throw new Error('Invalid Claude persistence configuration.'); }
  if (!record(value)) throw new Error('Invalid Claude persistence configuration.');
  const config: Partial<ClaudeSessionConfig> = {};
  for (const key of ['cwd', 'model', 'reasoningEffort', 'systemPrompt', 'instructions'] as const) if (typeof value[key] === 'string') config[key] = value[key];
  if (typeof value.planning === 'boolean') config.planning = value.planning;
  if (isResumableClaudePermissionMode(value.permissionMode)) config.permissionMode = value.permissionMode;
  if (value.access === 'read_only') config.access = 'read_only';
  return config;
}
