import { nativePrefixResumeHandle, successionResumeHandle } from './local-succession-preparation.js';
import {readableTitle} from './session-title.js';
import { currentRequest, runStage } from './observability/request-scope.js';
import { sessionRefOf } from './observability/observability.js';
import { observeWait, resolveAgentNativePrefixCapability, resolveAgentProviderBehaviour, serializeAgentEmptyCreationResult, type AgentNativePrefixTarget, type AgentProviderDescriptor } from '@orchardworks/agent-provider-sdk';
import {acquireNativeSession, inspectNativeOwner, NativeSessionOwnerError, type NativeSessionLease, type NativeOwnerDiagnostic, type NativeOwnerIdentity, type NativeHandoffGrant, type NativeHandoffOutcome} from './native-session-owner.js';
import { divergedByContent, mayReleaseIdleForked } from './transcript-divergence.js';
import { createHash, randomUUID } from 'node:crypto';
import type {RemoteSessionSummary} from '@orchardworks/agent-session-runtime';
import type { AgentHistoryQuery, AgentPersistenceHandle, AgentProviderAdapter, AgentSession, AgentSessionExtensions } from '@orchardworks/agent-provider-sdk';
import type { AgentHostDirectory, AgentHostWorkspace } from './host.js';
import type { DirectoryIncidentFacts } from './session-core/types.js';
import { describeExtensionChange, extensionChangeByName, judgeSessionExtensions, sessionExtensionIdentity } from './session-extension-identity.js';
import { SessionReferenceStore, disposeAfterSourceGrantFailure, setSourceReferenceRemoved, sourceReferenceGuard, sourceReferenceState, sourceSessionExtensions, type SourceBindingReader, type SourceGrant } from './session-reference.js';
import type { SessionCreationStore } from './session-creation-store.js';
import type { SessionHostAccessSource } from './session-callers.js';

export type ManagedStdioProvider = Pick<AgentProviderAdapter, 'createSession' | 'resumeSession' | 'readSessionHistory' | 'nativePrefix'> & {
    /** What the adapter declares of its CLI; its concurrency model keys the divergence rule. */
    readonly descriptor?: Pick<AgentProviderDescriptor, 'behaviour'>;
    validatePromptEdit?(target: AgentNativePrefixTarget): Promise<void>;
    /** Pre-effect guarantee: ordinary createSession returns a same-provider ID with nonempty trim,
     * at most this many UTF-16 units. Covers every selected create mode, not resume/fork or history. */
    readonly createdSessionIdMaxLength?: number;
    listSessions(): Promise<RemoteSessionSummary[]>;
    /**
     * A loaded session of a runtime that keeps the conversation in memory: whether nothing runs for it, when this process last wrote to it,
     * and the records of its transcript it holds, read when it loaded or written since, newest last.
     */
    sessionState?(id: string): { quiet: boolean; writtenAt: number; records: readonly string[] } | undefined;
    sessionNativeUpdatedAt?(id: string): Promise<number | undefined>;
    /** The records of a session's transcript as a new attachment would read them, newest last; undefined when it cannot be read. */
    sessionTranscript?(id: string): Promise<readonly string[] | undefined>;
    readSessionTitle?(id: string): Promise<string | undefined>;
    renameSession?(id: string, title: string): Promise<string>;
    validateSessionTitle?(title: string): void;
    /** Some runtimes expose metadata writes only on a loaded native session. */
    sessionRenameRequiresOpen?: boolean;
    sessionWorkspace?(id: string, handle?: AgentPersistenceHandle): Promise<string | undefined>;
    openChildSession?(parent: string, child: string): Promise<AgentSession>;
    dispose?(): Promise<void>;
    releaseSession?(id: string): Promise<void>;
    /** Only clean up a failed open owned by this provider; never close an external writer. */
    cleanupFailedSession?(id: string): Promise<void>;
    /**
     * Ends the native process this provider started for the session, firmly: a stop request, then a kill once `graceMs` passed. It never
     * touches a process the provider did not start. Rejects when the process still cannot be confirmed gone.
     */
    terminateSession?(id: string, graceMs: number): Promise<'exited' | 'terminated' | 'killed'>;
    /**
     * Processes outside this Controller that run the CLI on the session, which no ownership record names (a terminal started with the
     * CLI's own command). Read only when the adapter declares `concurrency.probe: 'process_arguments'`. `generation` names exactly these.
     */
    nativeWriters?(id: string): Promise<{ generation: string; description: string } | undefined>;
    /** Ends the processes `nativeWriters` named, SIGTERM then SIGKILL after `graceMs`; rejects with `native_owner_changed` when they are others now. */
    endNativeWriters?(id: string, generation: string, graceMs: number): Promise<void>;
    /** The native process, its children and the other writers of the session, for an incident record; pids, ages and program names only. */
    incidentFacts?(id: string): Promise<{ process?: NonNullable<DirectoryIncidentFacts['nativeProcess']>; writers: NonNullable<DirectoryIncidentFacts['otherWriters']> }>;
  };

/** How long an open of one session may be joined by later opens before they start their own. */
const OPEN_STALE_MS = 30_000;

/** Owns stdio sessions and their managed native leases independently of the paired uplink. */
export function createManagedStdioDirectory(
  providerId: string,
  displayName: string,
  provider: ManagedStdioProvider,
  workspaces: readonly AgentHostWorkspace[],
  ownership?: {root: string; onDiagnostic?: (event: NativeOwnerDiagnostic) => void; stopDeadlineMs?: number; terminateAfterMs?: number; terminateGraceMs?: number; openStaleMs?: number},
  references?: SessionReferenceStore,
  /** Where the creation handles of sessions created here are kept, for an agent that saves a session only with its first message. */
  creations?: SessionCreationStore,
): AgentHostDirectory {
  const opened = new Map<string, { session: AgentSession; handle: AgentPersistenceHandle; createdAt: string; extensionIdentity: string; sourceAvailable: boolean; nativeCreation?: string; nativePrefix?: string; owner?: NativeSessionLease }>();
  const leases = new Map<string, NativeSessionLease>();
  const yielded = new Set<string>();
  /** Managed sessions that were told to shut down: never handed out again, whether or not their runtime still reports itself open. */
  const retired = new WeakSet<AgentSession>();
  const unconfirmedStarts = new Set<string>();
  const rejectedStarts = new Map<string, { session: AgentSession; owner?: NativeSessionLease }>();
  const controllerTools = new Set<string>();
  /** The native update time a listing or a check last saw, from which a diverged transcript's quiet time counts. */
  const listedAt = new Map<string, number>();
  // A CLI that forks a transcript two writers use continues a resident session from its own last message, so what another process wrote is
  // not seen by it. The transcript's content decides divergence (`transcript-divergence.ts`), keyed on the declared concurrency model,
  // never on the provider; a diverged session, once nothing runs for it, is released and read again.
  const forks = resolveAgentProviderBehaviour(provider.descriptor ?? {}).concurrency.model === 'fork_on_divergence'
    && !!provider.sessionState && !!provider.sessionTranscript;
  /** Each session's last content check: valid while the session holds the same records and the transcript has the same update time. */
  const verdicts = new Map<string, { updatedAt: number | undefined; held: number; last: string | undefined; diverged: boolean }>();
  const verdictOf = (id: string, state: { records: readonly string[] }) => {
    const verdict = verdicts.get(id);
    return verdict && verdict.held === state.records.length && verdict.last === state.records.at(-1) ? verdict : undefined;
  };
  /** Reads the transcript of a quiet session, unless its update time and what the session holds are those of the last check. */
  async function checkDivergence(id: string, listedUpdatedAt?: number): Promise<boolean> {
    const updatedAt = listedUpdatedAt ?? await provider.sessionNativeUpdatedAt?.(id);
    if (updatedAt !== undefined) listedAt.set(id, Math.max(listedAt.get(id) ?? updatedAt, updatedAt));
    const state = provider.sessionState!(id);
    if (!state?.quiet) return false;
    const known = verdictOf(id, state);
    if (known && updatedAt !== undefined && known.updatedAt === updatedAt) return known.diverged;
    const transcript = await provider.sessionTranscript!(id).catch(() => undefined);
    // A turn that began meanwhile, or a transcript that could not be read, gives no verdict.
    const after = provider.sessionState!(id);
    if (!transcript || !after?.quiet || after.records.length !== state.records.length || after.records.at(-1) !== state.records.at(-1)) return false;
    const diverged = divergedByContent(state.records, transcript);
    verdicts.set(id, { updatedAt, held: state.records.length, last: state.records.at(-1), diverged });
    return diverged;
  }
  let sourceAccessCheck: ((id: string) => Promise<void>) | undefined;
  let sourceBindingReader: SourceBindingReader | undefined;
  let sourceReferenceAncestors: ((id: string, preparationHandle?: AgentPersistenceHandle) => Promise<readonly string[]>) | undefined;
  let hostAccess: SessionHostAccessSource | undefined;
  let onHandoff: ((id: string, next: NativeOwnerIdentity) => Promise<void>) | undefined;
  let onHandoffAdmission: ((id: string, current: NativeOwnerIdentity, next: NativeOwnerIdentity) => NativeHandoffGrant) | undefined;
  /** An open in flight, with when it began: a later open joins it only while it can still finish (see `OPEN_STALE_MS`). */
  const loading = new Map<string, { promise: Promise<AgentSession>; startedAt: number; abandoned: boolean }>();
  let onDisposeForced: ((id: string) => void) | undefined;
  /** Runtimes whose process was ended by force: whatever still holds one disposes it without waiting for a process that is gone. */
  const forcedOut = new WeakSet<AgentSession>();
  const afterMs = (ms: number) => new Promise<'late'>(resolve => { const timer = setTimeout(() => resolve('late'), ms); timer.unref?.(); });
  /**
   * The end of a runtime whose shutdown did not finish: its process is ended by pid (SIGTERM, then SIGKILL after the grace, by the provider), and
   * only once that is confirmed is the runtime marked gone, so nothing that waited for its dispose waits any longer and the next open starts
   * a new one. A process that cannot be confirmed gone fails and holds the runtime as it was.
   */
  async function endByForce(id: string, session: AgentSession | undefined, owner: NativeSessionLease | undefined, via: string, graceMs?: number): Promise<'exited' | 'terminated' | 'killed'> {
    const grace = graceMs ?? ownership?.terminateGraceMs ?? 2000;
    // An owner's request to end the process is no failure; only a deadline that passed is a diagnostic and an incident.
    const requested = via === 'maintenance';
    if (!requested) ownership?.onDiagnostic?.({event: 'native_stop_deadline_exceeded', providerId, sessionId: id, generation: '', at: new Date().toISOString(), outcome: via});
    if (!provider.terminateSession) throw new NativeSessionOwnerError('native_stop_unconfirmed', 'The native process did not stop and this provider cannot end it.');
    let outcome: 'exited' | 'terminated' | 'killed';
    try { outcome = await observeWait('process_exit', provider.terminateSession(id, grace), { ref: sessionRefOf(id), deadlineMs: grace * 2, abandonable: true }); }
    catch (error) { throw new NativeSessionOwnerError('native_stop_unconfirmed', error instanceof Error ? error.message : 'The native process could not be ended.'); }
    if (session) { retired.add(session); forcedOut.add(session); }
    if (!session || opened.get(id)?.session === session) opened.delete(id);
    // The lease goes with the runtime; a release that does not finish within the grace is left behind, never waited for.
    if (owner) { await Promise.race([owner.release().catch(() => undefined), afterMs(grace)]); if (leases.get(id) === owner) leases.delete(id); }
    ownership?.onDiagnostic?.({event: requested ? 'native_process_ended' : 'native_dispose_forced', providerId, sessionId: id, generation: '', at: new Date().toISOString(), outcome: via});
    if (!requested) try { onDisposeForced?.(id); } catch { /* A listener cannot undo the end of the runtime. */ }
    return outcome;
  }
  async function lease(id: string, takeOver?: string) {
    if (!ownership) return undefined;
    const key = {...ownership, providerId, sessionId: id};
    if (yielded.has(id) && !takeOver && !await inspectNativeOwner(key)) throw new NativeSessionOwnerError('native_session_released', 'Control was transferred to the CLI. Explicitly take control to reopen this session.', {kind: 'native_cli', generation: leases.get(id)!.generation});
    const value = await acquireNativeSession({...key, kind: 'controller', takeOver});
    leases.set(id, value); yielded.delete(id); return value;
  }
  /** The probe the adapter declares for writers it cannot see through an ownership record. */
  const seesTerminals = resolveAgentProviderBehaviour(provider.descriptor ?? {}).concurrency.probe === 'process_arguments' && !!provider.nativeWriters && !!provider.endNativeWriters;
  /**
   * A terminal that opened the session with the CLI's own command left no ownership record, so before this Controller opens the session
   * the process list is asked. The person is asked to take over (the generation names what they were shown); on their confirmation those
   * processes are ended, and only then does the session open. A session an ownership record names is left to that record.
   */
  async function settleTerminals(id: string, takeOver: string | undefined): Promise<void> {
    if (!seesTerminals || ownership && await inspectNativeOwner({...ownership, providerId, sessionId: id})) return;
    const writers = await provider.nativeWriters!(id).catch(() => undefined);
    if (!writers) return;
    if (takeOver === undefined) throw new NativeSessionOwnerError('native_session_owned', `This session is open in a terminal outside the Controller (${writers.description}). Taking over ends that terminal process.`, {kind: 'native_cli', generation: writers.generation});
    if (takeOver !== writers.generation) throw new NativeSessionOwnerError('native_owner_changed', 'The terminal holding this session changed. Check the session before taking over again.', {kind: 'native_cli', generation: writers.generation});
    try { await observeWait('takeover_call', provider.endNativeWriters!(id, writers.generation, ownership?.terminateGraceMs ?? 3000), { ref: sessionRefOf(id), deadlineMs: (ownership?.terminateGraceMs ?? 3000) * 2 }); }
    catch (error) {
      const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'native_stop_unconfirmed';
      throw new NativeSessionOwnerError(code, error instanceof Error ? error.message : 'The terminal process could not be ended.');
    }
  }
  async function releaseFailedStart(id: string): Promise<void> {
    if (!unconfirmedStarts.has(id)) return;
    await provider.cleanupFailedSession?.(id);
    await leases.get(id)?.release();
    unconfirmedStarts.delete(id);
  }
  async function releaseRejectedStart(id: string): Promise<void> {
    const rejected = rejectedStarts.get(id);
    if (!rejected) return;
    await rejected.session.dispose();
    await rejected.owner?.release();
    rejectedStarts.delete(id);
  }
  function managed(session: AgentSession, id: string, owner?: NativeSessionLease): AgentSession {
    if (!owner && !references) return session;
    let transferring = false, shutdownRequested = false, nativeReleased = false, endedByForce = false;
    let shutdown: Promise<void> | undefined;
    const releaseNative = async () => {
      if (nativeReleased) return;
      if (!provider.releaseSession) throw new Error('Native release cannot be confirmed.');
      await provider.releaseSession(id);
      nativeReleased = true;
    };
    const dispose = async () => {
      if (endedByForce || forcedOut.has(managedSession)) return;
      shutdownRequested = true; retired.add(managedSession);
      const entry = opened.get(id);
      if (entry?.session === managedSession) entry.sourceAvailable = false;
      shutdown ??= (async () => {
        const info = await session.runtimeInfo();
        const entry = opened.get(id);
        if (entry?.session === managedSession && info.persistence) entry.handle = info.persistence;
        if (transferring) await releaseNative();
        await session.dispose();
      })().catch(error => { shutdown = undefined; throw error; });
      const finishing = (async () => { await shutdown; if (!transferring) await owner?.release(); })();
      // A handoff has its own deadline (`stopWithin`); every other shutdown ends by force when it passes this one.
      if (transferring) { await finishing; return; }
      const outcome = await Promise.race([finishing.then(() => 'done' as const), afterMs(ownership?.terminateAfterMs ?? 5000)]);
      if (outcome === 'done') return;
      void finishing.catch(() => undefined);
      await endByForce(id, managedSession, owner, 'dispose');
      endedByForce = true;
    };
    // The shutdown a takeover asks for has a deadline. Past it the provider ends the process it started, by force; if even that is not
    // confirmed the handoff fails and this directory holds the session as before, so the next open is not held by a stuck release.
    const stopWithin = async (): Promise<NativeHandoffOutcome> => {
      // Closing the Relay's agent disposes the session too, so it is part of the stop that has the deadline.
      const stopping = (async () => { await onHandoff?.(id, {kind: 'controller', generation: owner!.generation}); await dispose(); await releaseNative(); })();
      void stopping.catch(() => undefined);
      const within = (ms: number) => new Promise<boolean>(resolve => { const timer = setTimeout(() => resolve(false), ms); void stopping.then(() => { clearTimeout(timer); resolve(true); }, () => { clearTimeout(timer); resolve(true); }); });
      if (await within(ownership?.terminateAfterMs ?? 5000)) { await stopping; return 'requested'; }
      const grace = ownership?.terminateGraceMs ?? 2000;
      ownership?.onDiagnostic?.({event: 'native_stop_deadline_exceeded', providerId, sessionId: id, generation: owner!.generation, at: new Date().toISOString()});
      if (!provider.terminateSession) throw new NativeSessionOwnerError('native_stop_unconfirmed', 'The native process did not stop and this provider cannot end it.');
      try { await observeWait('process_exit', provider.terminateSession(id, grace), { ref: sessionRefOf(id), deadlineMs: grace * 2 }); }
      catch (error) { throw new NativeSessionOwnerError('native_stop_unconfirmed', error instanceof Error ? error.message : 'The native process could not be ended.'); }
      if (!await within(grace)) throw new NativeSessionOwnerError('native_stop_unconfirmed', 'The native session did not finish closing after its process ended.');
      await stopping;
      return 'forced';
    };
    owner?.activate(async next => {
      transferring = true; yielded.add(id);
      try {
        // A directory shutdown may have started before this transfer request; releaseNative is part of the stop.
        return await stopWithin();
      } catch (error) { transferring = false; yielded.delete(id); throw error; }
    }, next => { void onHandoff?.(id, next).catch(error => ownership?.onDiagnostic?.({event: 'native_handoff_notification_failed', providerId, sessionId: id, generation: owner.generation, at: new Date().toISOString(), outcome: String(error)})); }, next => onHandoffAdmission ? onHandoffAdmission(id, { kind: 'controller', generation: owner.generation }, next) : { completed() {}, failed() {} });
    const managedSession = new Proxy(session, {get(target, key) {
      if (key === 'dispose') return dispose;
      const value = Reflect.get(target, key, target);
      if (typeof value !== 'function') return value;
      if (owner && ['sendMessage','sendMessageContent','steer','cancel','respondToInteraction','setPlanning','setSessionSetting','executeCommand','readResource'].includes(String(key))) return (...args: unknown[]) => {
        if (shutdownRequested || !owner.active) return Promise.reject(new Error('Native control was transferred. Take ownership before interacting.'));
        return Reflect.apply(value, target, args);
      };
      return value.bind(target);
    }});
    return managedSession;
  }
  /**
   * Closes the runtime a reopen replaces. Its shutdown has `terminateAfterMs`; past it the adapter ends the process it started, by force,
   * and once that is confirmed the reopen goes on whatever the rest of the shutdown (a pump, an MCP server, a journal) still does. A process
   * that cannot be confirmed gone fails the reopen, and the next attach tries again.
   */
  async function closeBeforeReopen(id: string, session: AgentSession): Promise<void> {
    const ref = sessionRefOf(id);
    const closing = observeWait('dispose', session.dispose(), { ref, deadlineMs: ownership?.terminateAfterMs ?? 5000, abandonable: true });
    const settled = new Promise<boolean>(resolve => { void closing.then(() => resolve(true), () => resolve(true)); });
    const within = (ms: number) => new Promise<boolean>(resolve => { const timer = setTimeout(() => resolve(false), ms); void settled.then(() => { clearTimeout(timer); resolve(true); }); });
    if (await within(ownership?.terminateAfterMs ?? 5000)) { await closing; return; }
    const grace = ownership?.terminateGraceMs ?? 2000;
    await endByForce(id, session, leases.get(id), 'reopen');
    if (!await within(grace)) ownership?.onDiagnostic?.({event: 'native_close_abandoned', providerId, sessionId: id, generation: '', at: new Date().toISOString(), outcome: 'process ended; the rest of the shutdown did not finish'});
  }
  let discovery: Promise<RemoteSessionSummary[]> | undefined;
  let closed = false;
  let closing: Promise<void> | undefined;
  async function discover(): Promise<RemoteSessionSummary[]> {
    const summaries = new Map((await provider.listSessions()).map((summary) => [summary.nativeSessionId, { ...summary, title: readableTitle(summary.title, `${displayName} session`) }]));
    for (const summary of summaries.values()) { const at = Date.parse(summary.updatedAt); if (Number.isFinite(at)) listedAt.set(summary.nativeSessionId, at); }
    for (const [nativeSessionId, entry] of opened) {
      const info = await entry.session.runtimeInfo();
      const previous = summaries.get(nativeSessionId);
      summaries.set(nativeSessionId, { nativeSessionId, providerId, title: previous?.title ?? `New ${displayName} session`,
        ...(info.cwd ?? previous?.workspace ? { workspace: info.cwd ?? previous?.workspace } : {}),
        createdAt: previous?.createdAt ?? entry.createdAt, updatedAt: previous?.updatedAt ?? entry.createdAt,
        state: info.status === 'running' ? 'running' : info.status === 'waiting' ? 'waiting' : info.status === 'failed' ? 'unavailable' : info.status === 'idle' ? 'idle' : 'unknown' });
    }
    return [...summaries.values()];
  }
  async function remember(session: AgentSession, owner: NativeSessionLease | undefined, extensionIdentity: string, expectedId?: string): Promise<string> {
    try {
      if (closed) throw new Error(`${displayName} directory is closed.`);
      const info = await session.runtimeInfo();
      if (closed) throw new Error(`${displayName} directory is closed.`);
      if (!info.persistence || !info.sessionId) throw new Error(`${displayName} did not return a native persistence handle.`);
      if (info.providerId !== providerId || info.persistence.providerId !== providerId || info.persistence.sessionId !== info.sessionId
        || expectedId !== undefined && info.sessionId !== expectedId) throw new Error(`${displayName} returned a mismatched native session identity.`);
      owner ??= await lease(info.sessionId);
      if (closed) throw new Error(`${displayName} directory is closed.`);
      session = managed(session, info.sessionId, owner);
      opened.set(info.sessionId, { session, handle: info.persistence, createdAt: new Date().toISOString(), extensionIdentity, sourceAvailable: true, owner });
      return info.sessionId;
    } catch (error) {
      try { await session.dispose(); await owner?.release(); }
      catch (cleanupError) {
        rejectedStarts.set(expectedId ?? randomUUID(), { session, owner });
        throw new AggregateError([error, cleanupError], `${displayName} initialization cleanup could not be confirmed.`);
      }
      throw error;
    }
  }
  async function lookupSourceGrant(id: string, preparationHandle?: AgentPersistenceHandle) {
    return references?.resolve(sourceReferenceAncestors ? await sourceReferenceAncestors(id, preparationHandle) : [id]);
  }
  async function readSource(id: string, query: AgentHistoryQuery) {
    await requireSourceAccess(id);
    if (!provider.readSessionHistory) throw new Error('Source history tools are unavailable on this Host.');
    const page = await provider.readSessionHistory(id, query);
    await requireSourceAccess(id);
    return page;
  }
  async function requireSourceAccess(id: string) {
    if (closed) throw new Error(`${displayName} directory is closed.`);
    const check = sourceAccessCheck;
    await check?.(id);
    if (closed) throw new Error(`${displayName} directory is closed.`);
    if (sourceAccessCheck !== check) throw new Error('Source access policy changed during validation.');
  }
  function requireSourceReader(id: string, session: AgentSession) {
    if (closed) throw new Error(`${displayName} directory is closed.`);
    const entry = opened.get(id);
    if (entry?.session !== session || !entry.sourceAvailable || entry.owner && !entry.owner.active) throw new Error('Source reader control was transferred or closed.');
  }
  async function validateSourceReader(id: string, session: AgentSession) {
    requireSourceReader(id, session);
    const info = await session.runtimeInfo();
    requireSourceReader(id, session);
    if (info.status === 'closed') throw new Error('Source reader is closed.');
    if (info.providerId !== providerId || info.sessionId !== id || info.persistence?.providerId !== providerId || info.persistence.sessionId !== id) throw new Error('Source reader identity does not match.');
  }
  function sourceExtensions(source: string, reader: () => string | undefined, readerSession: () => AgentSession | undefined = () => undefined, canonicalReader?: string) {
    const extensions = sourceSessionExtensions(source, readSource, async query => {
      if (closed) throw new Error(`${displayName} directory is closed.`);
      const id = reader();
      const session = id && opened.get(id)?.session;
      if (!id || !session || session !== readerSession()) throw new Error('Source reader identity is not ready or is obsolete.');
      await validateSourceReader(id, session);
      requireSourceReader(id, session);
      const localSources = new Set<string>();
      const readLocal = async (sourceId: string, historyQuery: AgentHistoryQuery) => {
        const result = await readSource(sourceId, historyQuery);
        localSources.add(sourceId);
        return result;
      };
      let page;
      if (sourceBindingReader) page = await sourceBindingReader(id, source, query, readLocal, canonicalReader);
      else {
        if (query.sourceContext) throw new Error('Source context is unavailable on this Host.');
        page = { ...await readLocal(source, query), sourceSessionId: source };
      }
      await validateSourceReader(id, session);
      for (const sourceId of localSources) {
        await requireSourceAccess(sourceId);
        requireSourceReader(id, session);
      }
      requireSourceReader(id, session);
      return page;
    }, sourceReferenceGuard(references, () => canonicalReader ?? reader()));
    return { instructions: extensions.systemPrompt, tools: extensions.tools };
  }
  function composeExtensions(base: AgentSessionExtensions = {}, additional: AgentSessionExtensions = {}): AgentSessionExtensions {
    if (base.systemPrompt !== undefined && additional.systemPrompt !== undefined && base.systemPrompt !== additional.systemPrompt) throw new Error('Conflicting native system prompt extensions.');
    const tools = [...(base.tools ?? []), ...(additional.tools ?? [])];
    if (new Set(tools.map(tool => tool.name)).size !== tools.length) throw new Error('Duplicate or conflicting session tool names.');
    const instructions = [...new Set([base.instructions, additional.instructions].filter((value): value is string => !!value))].join('\n\n');
    const toolNamespaces = [...(base.toolNamespaces ?? []), ...(additional.toolNamespaces ?? [])];
    if (new Set(toolNamespaces.map(namespace => namespace.name)).size !== toolNamespaces.length) throw new Error('Duplicate session tool namespaces.');
    return { ...(base.systemPrompt !== undefined || additional.systemPrompt !== undefined ? { systemPrompt: base.systemPrompt ?? additional.systemPrompt } : {}),
      ...(instructions ? { instructions } : {}), ...(tools.length ? { tools } : {}), ...(toolNamespaces.length ? { toolNamespaces } : {}),
      ...(base.execution ?? additional.execution ? { execution: base.execution ?? additional.execution } : {}),
      ...(base.access ?? additional.access ? { access: base.access ?? additional.access } : {}) };
  }
  /** A prompt-edit branch holds no grant of its own; it reads as the reader that holds one, so cursors and routing carry over. */
  function grantExtensions(grant: SourceGrant, requested: AgentSessionExtensions | undefined, reader: () => string | undefined, readerSession?: () => AgentSession | undefined) {
    if (!provider.readSessionHistory) throw new Error('Source history tools are unavailable on this Host.');
    const base = { ...(grant.systemPromptProvided ?? !!grant.systemPrompt ? { systemPrompt: grant.systemPrompt } : {}), ...(grant.instructions ? { instructions: grant.instructions } : {}) };
    return composeExtensions(composeExtensions(base, requested), sourceExtensions(grant.sourceNativeSessionId, reader, readerSession, grant.handle.sessionId));
  }
  async function resumedExtensions(id: string, requested: AgentSessionExtensions | undefined, preparationHandle: AgentPersistenceHandle | undefined, reader: () => string | undefined, readerSession?: () => AgentSession | undefined) {
    const grant = await lookupSourceGrant(id, preparationHandle);
    if (!grant) { composeExtensions(requested); return requested; }
    return grantExtensions(grant, requested, reader, readerSession);
  }
  const directory: AgentHostDirectory = {
    providerId,
    supportsSourceReferences: !!references && !!provider.readSessionHistory,
    async supportsBoundedSourceCreate(input) {
      const limit = provider.createdSessionIdMaxLength;
      return !closed && !!input.sourceNativeSessionId?.trim() && !input.editNativeSessionId && !input.editTurnId && !input.editMessageId
        && typeof limit === 'number' && Number.isInteger(limit) && limit > 0 && limit <= 512;
    },
    setSourceAccessCheck(check) { sourceAccessCheck = check; },
    setSourceBindingReader(reader) { sourceBindingReader = reader; },
    setSourceReferenceAncestors(resolve) { sourceReferenceAncestors = resolve; },
    setSessionHostAccess(source) { hostAccess = source; },
    sourceReferences: () => references?.list() ?? Promise.resolve([]),
    async sourceReference(id) { return sourceReferenceState(await lookupSourceGrant(id)); },
    async setSourceReferenceRemoved(id, removed) { return setSourceReferenceRemoved(references, await lookupSourceGrant(id), removed); },
    requiresController: id => controllerTools.has(id),
    ...(forks ? {
      divergedAt: (id: string) => { const state = provider.sessionState!(id); return state && verdictOf(id, state)?.diverged ? state.writtenAt : undefined; },
      checkDivergence,
    } : {}),
    // Every runtime may be released at idle once nothing runs for it (`transcript-divergence.ts`, D4); divergence is one more reason, never the only one.
    canReleaseSession: (id: string) => {
      if (!provider.sessionState) return true;
      const state = provider.sessionState(id);
      if (!state) return false;
      if (!forks) return state.quiet;
      return mayReleaseIdleForked({ quiet: state.quiet, diverged: verdictOf(id, state)?.diverged, nativeUpdatedAt: listedAt.get(id) }, Date.now());
    },
    list() { if (closed) throw new Error(`${displayName} directory is closed.`); return discovery ??= discover().finally(() => { discovery = undefined; }); },
    workspaces: () => [...workspaces],
    ...(provider.readSessionTitle ? {async sessionTitle(id: string) { return readableTitle(await provider.readSessionTitle!(id)); }} : {}),
    ...(provider.renameSession ? {
      async validateSessionRename(id: string, title: string) {
        if (closed) throw new Error(`${displayName} directory is closed.`);
        provider.validateSessionTitle?.(title);
        if (provider.sessionRenameRequiresOpen) await directory.open(id);
      },
      async renameSession(id: string, title: string) {
        await directory.validateSessionRename!(id, title);
        return provider.renameSession!(id, title);
      },
    } : {}),
    ...(provider.sessionWorkspace ? { async sessionWorkspace(id: string, handle?: AgentPersistenceHandle) {
      return provider.sessionWorkspace!(id, handle ?? (await references?.get(id))?.handle ?? await creations?.get(id));
    } } : {}),
    async create(input, evidence) {
      if (closed) throw new Error(`${displayName} directory is closed.`);
      const selected = input.workspaceId === undefined ? undefined : workspaces.find(({ id }) => id === input.workspaceId);
      if (input.workspaceId !== undefined && !selected) throw new Error(`Unknown ${displayName} workspace.`);
      const cwd = input.cwd ?? selected?.path ?? workspaces[0]?.path;
      const { sourceNativeSessionId, ...inputConfig } = input;
      if (sourceNativeSessionId && (!references || !provider.readSessionHistory)) throw new Error('Source references are unavailable on this Host.');
      let readerId: string | undefined;
      let readerSession: AgentSession | undefined;
      const extensions = composeExtensions(inputConfig, sourceNativeSessionId ? sourceExtensions(sourceNativeSessionId, () => readerId, () => readerSession) : {});
      const access = hostAccess?.creation();
      const config = { ...inputConfig, ...extensions, sessionId: randomUUID(), ...(cwd ? { cwd } : {}), ...(access ? { hostAccess: access.hostAccess } : {}) };
      const identity = sessionExtensionIdentity(config);
      const native = await provider.createSession(config);
      evidence?.completed();
      const id = await remember(native, undefined, identity);
      // Without its credential saved, the session still works; its commands only cannot identify it.
      await access?.bind(id).catch(() => undefined);
      const entry = opened.get(id)!;
      if (config.tools?.length) controllerTools.add(id);
      if (sourceNativeSessionId) {
        try { await references!.set({ sourceNativeSessionId, systemPrompt: inputConfig.systemPrompt ?? '', systemPromptProvided: inputConfig.systemPrompt !== undefined, instructions: inputConfig.instructions, handle: entry.handle }); }
        catch (error) {
          entry.sourceAvailable = false;
          return disposeAfterSourceGrantFailure(error, async () => {
            await entry.session.dispose(); if (opened.get(id) === entry) opened.delete(id); controllerTools.delete(id);
          });
        }
      } else {
        // Without it the session still works; it only cannot reopen before its first message after a restart.
        await creations?.set(entry.handle).catch(() => undefined);
      }
      if (closed) throw new Error(`${displayName} directory is closed.`);
      if (opened.get(id) !== entry || !entry.sourceAvailable || entry.owner && !entry.owner.active) throw new Error('Source reader control was transferred or closed during creation.');
      readerId = id;
      readerSession = entry.session;
      return id;
    },
    ...(resolveAgentNativePrefixCapability(provider) ? {
      async supportsNativePrefix(target: AgentNativePrefixTarget) {
        const capability = resolveAgentNativePrefixCapability(provider);
        if (closed || !capability || capability.createdSessionIdMaxLength > 512) return false;
        await requireSourceAccess(target.nativeSessionId);
        if (await lookupSourceGrant(target.nativeSessionId) && (!sourceReferenceAncestors || !sourceBindingReader)) return false;
        await capability.validate(target); return true;
      },
      async createNativePrefix(target: AgentNativePrefixTarget, extensions: AgentSessionExtensions, evidence: { completed(): void } | undefined, candidateKnown: (handle: AgentPersistenceHandle) => Promise<void>) {
        const capability = resolveAgentNativePrefixCapability(provider);
        if (closed || !capability || capability.createdSessionIdMaxLength > 512) throw new Error('Native prefix preparation is unavailable.');
        if (typeof candidateKnown !== 'function') throw new Error('Native prefix creation requires a checkpoint.');
        await requireSourceAccess(target.nativeSessionId);
        const grant = await lookupSourceGrant(target.nativeSessionId);
        if (grant && (!sourceReferenceAncestors || !sourceBindingReader)) throw new Error('Source prefix routing is unavailable on this Host.');
        composeExtensions(extensions);
        let readerId: string | undefined;
        let readerSession: AgentSession | undefined;
        const boundExtensions = grant ? grantExtensions(grant, extensions, () => readerId, () => readerSession) : extensions;
        let checkpoint: AgentPersistenceHandle | undefined;
        const session = await capability.create(target, boundExtensions, async handle => {
          checkpoint = nativePrefixResumeHandle(providerId, handle.sessionId, handle);
          await candidateKnown(checkpoint);
        });
        if (!checkpoint) { await session.dispose(); throw new Error('Native prefix creation did not checkpoint its handle.'); }
        evidence?.completed();
        const id = await remember(session, undefined, sessionExtensionIdentity(boundExtensions), checkpoint.sessionId);
        const handle = nativePrefixResumeHandle(providerId, id, checkpoint);
        const entry = opened.get(id)!;
        entry.nativePrefix = JSON.stringify(handle);
        if (boundExtensions.tools?.length) controllerTools.add(id);
        readerId = id;
        readerSession = entry.session;
        return handle;
      },
      async verifyNativePrefix(target: AgentNativePrefixTarget, handle: AgentPersistenceHandle) {
        const capability = resolveAgentNativePrefixCapability(provider);
        if (closed || !capability || capability.createdSessionIdMaxLength > 512) throw new Error('Native prefix verification is unavailable.');
        await requireSourceAccess(target.nativeSessionId);
        await capability.verify(target, nativePrefixResumeHandle(providerId, handle.sessionId, handle));
      },
      async validatePromptEdit(target: AgentNativePrefixTarget) {
        await requireSourceAccess(target.nativeSessionId);
        if (await lookupSourceGrant(target.nativeSessionId)) throw new Error('Editing previous prompts is unavailable in side or Ask conversations.');
        await resolveAgentNativePrefixCapability(provider)!.validate(target);
      },
    } : {}),
    async incidentFacts(nativeSessionId) {
      const owner = ownership ? await inspectNativeOwner({ ...ownership, providerId, sessionId: nativeSessionId }).catch(() => undefined) : undefined;
      const native = await provider.incidentFacts?.(nativeSessionId).catch(() => undefined);
      return { ...(owner ? { ownership: { kind: owner.kind, generation: createHash('sha256').update(owner.generation).digest('hex').slice(0, 16) } } : {}),
        handoff: yielded.has(nativeSessionId) ? 'yielded_to_native' : unconfirmedStarts.has(nativeSessionId) ? 'start_unconfirmed' : 'none',
        ...(native?.process ? { nativeProcess: native.process } : {}), ...(native?.writers.length ? { otherWriters: native.writers } : {}) };
    },
    setSessionHandoffHandler(handler) { onHandoff = handler; },
    setSessionHandoffAdmission(handler) { onHandoffAdmission = handler; },
    setDisposeForcedHandler(handler) { onDisposeForced = handler; },
    async endNativeProcess(nativeSessionId, graceMs) {
      const entry = opened.get(nativeSessionId);
      return endByForce(nativeSessionId, entry?.session, entry?.owner ?? leases.get(nativeSessionId), 'maintenance', graceMs);
    },
    async open(nativeSessionId, options) {
      if (closed) throw new Error(`${displayName} directory is closed.`);
      if (options?.nativePrefix && (options.nativeCreation || options.resumeHandle || options.resumeOptions)) throw new Error('Native prefix cannot use empty creation recovery options.');
      const prefixHandle = options?.nativePrefix && nativePrefixResumeHandle(providerId, nativeSessionId, options.nativePrefix);
      const prefixIdentity = prefixHandle ? JSON.stringify(prefixHandle) : undefined;
      const handle = prefixHandle || successionResumeHandle(providerId, nativeSessionId, options?.nativeCreation, options?.resumeHandle);
      if (options?.resumeOptions?.initializeEmpty && !handle) throw new Error('Empty initialization requires original creation evidence.');
      // A prefix branch of a first prompt is still empty until its first message; its handle is the original creation evidence.
      const resumeOptions = prefixHandle ? { initializeEmpty: true } : options?.resumeOptions;
      const creationIdentity = options?.nativeCreation ? serializeAgentEmptyCreationResult(options.nativeCreation) : undefined;
      const assertCreation = () => {
        if (creationIdentity && opened.get(nativeSessionId)?.nativeCreation !== creationIdentity) throw new Error('Existing attachment does not match the original native creation evidence.');
        if (prefixIdentity && opened.get(nativeSessionId)?.nativePrefix !== prefixIdentity) throw new Error('Existing attachment does not match the original native prefix handle.');
      };
      // The runtime an attach finds open keeps its contract unless the attach requests another: then an idle one is closed and opened again.
      const judge = async (entry: { session: AgentSession; extensionIdentity: string } | undefined) => {
        if (!entry || options?.extensions === undefined) return 'keep' as const;
        const requested = await resumedExtensions(nativeSessionId, options.extensions, prefixHandle, () => nativeSessionId);
        const status = (await entry.session.runtimeInfo()).status;
        const verdict = judgeSessionExtensions(entry.extensionIdentity, requested, status);
        if (verdict !== 'keep') { const scope = currentRequest(); const diff = extensionChangeByName(entry.extensionIdentity, requested); if (scope && diff) scope.extensions = diff; }
        if (verdict !== 'keep') ownership?.onDiagnostic?.({event: `session_extensions_${verdict}`, providerId, sessionId: nativeSessionId, generation: '', at: new Date().toISOString(),
          outcome: `${status}: ${describeExtensionChange(entry.extensionIdentity, requested)}`});
        return verdict;
      };
      const pending = loading.get(nativeSessionId);
      if (pending) {
        // An open that outlives `openStaleMs` is not joined any more: it is dropped from the table, so this open starts its own instead of
        // waiting behind it. What the dropped open yields late is disposed by it, since nobody holds it.
        const joined = await Promise.race([pending.promise, afterMs(Math.max(0, pending.startedAt + (ownership?.openStaleMs ?? OPEN_STALE_MS) - Date.now()))]);
        if (joined === 'late') {
          if (loading.get(nativeSessionId) === pending) loading.delete(nativeSessionId);
          pending.abandoned = true; void pending.promise.catch(() => undefined);
          // The dropped open's lease goes with it, so this open can take its own.
          const held = leases.get(nativeSessionId);
          if (held) { await Promise.race([held.release().catch(() => undefined), afterMs(ownership?.terminateGraceMs ?? 2000)]); if (leases.get(nativeSessionId) === held) leases.delete(nativeSessionId); }
        } else {
          assertCreation();
          if (await judge(opened.get(nativeSessionId)) !== 'reopen') return joined;
        }
      }
      const entry = { promise: undefined as unknown as Promise<AgentSession>, startedAt: Date.now(), abandoned: false };
      const opening = (async () => {
        await releaseRejectedStart(nativeSessionId);
        await releaseFailedStart(nativeSessionId);
        const existing = opened.get(nativeSessionId);
        if (existing && !yielded.has(nativeSessionId) && !retired.has(existing.session) && (await existing.session.runtimeInfo()).status !== 'closed') {
          assertCreation();
          if (await judge(existing) !== 'reopen') return existing.session;
          await runStage('close', () => closeBeforeReopen(nativeSessionId, existing.session));
          await leases.get(nativeSessionId)?.release();
        } else if (existing) {
          // A closed runtime, or one whose control moved: its shutdown finishes, and its lease goes, before a new lease is taken.
          if (yielded.has(nativeSessionId) || retired.has(existing.session)) await runStage('close', () => closeBeforeReopen(nativeSessionId, existing.session));
          // Outside the handoff callback, so release can wait for a failed/in-flight transfer.
          await leases.get(nativeSessionId)?.release();
        }
        let readerReady = false;
        let readerSession: AgentSession | undefined;
        const extensions = await resumedExtensions(nativeSessionId, options?.extensions, prefixHandle, () => readerReady ? nativeSessionId : undefined, () => readerSession);
        await settleTerminals(nativeSessionId, options?.takeOver);
        const owner = await lease(nativeSessionId, options?.takeOver);
        const identity = sessionExtensionIdentity(extensions);
        // A session created here keeps its creation handle, a Side with its source reference. One that never received
        // input has no native history once its process is gone; only then does it reopen empty, from its latest handle.
        // With history, native state wins as usual.
        const creation = handle || !provider.sessionWorkspace ? undefined : (await references?.get(nativeSessionId))?.handle ?? await creations?.get(nativeSessionId);
        const created = creation && !await provider.sessionWorkspace!(nativeSessionId) ? existing?.handle ?? creation : undefined;
        const access = await hostAccess?.session(nativeSessionId);
        const resumeWith = created ? { ...resumeOptions, initializeEmpty: true } : resumeOptions;
        let session: AgentSession;
        try {
          session = await runStage('start', () => provider.resumeSession(handle ?? created ?? existing?.handle ?? { providerId, sessionId: nativeSessionId, opaque: '{}' }, extensions,
            access ? { ...resumeWith, hostAccess: access } : resumeWith));
        } catch (error) {
          if (owner) {
            unconfirmedStarts.add(nativeSessionId);
            await releaseFailedStart(nativeSessionId);
          }
          throw error;
        }
        // An open that was given up while the provider worked: what it yields late has no holder, and must not take the place of a newer open.
        if (entry.abandoned) { await session.dispose().catch(() => undefined); throw new Error('This open was given up before it finished.'); }
        // A session read again holds what its transcript holds now: an earlier verdict says nothing of it.
        verdicts.delete(nativeSessionId);
        await remember(session, owner, identity, nativeSessionId);
        if (creationIdentity) opened.get(nativeSessionId)!.nativeCreation = creationIdentity;
        if (prefixIdentity) opened.get(nativeSessionId)!.nativePrefix = prefixIdentity;
        if (extensions?.tools?.length) controllerTools.add(nativeSessionId);
        readerReady = true;
        readerSession = opened.get(nativeSessionId)!.session;
        return opened.get(nativeSessionId)!.session;
      })();
      entry.promise = opening;
      loading.set(nativeSessionId, entry);
      try { return await opening; } finally { if (loading.get(nativeSessionId) === entry) loading.delete(nativeSessionId); }
    },
    close() {
      if (closing) return closing;
      closed = true;
      return closing = (async () => {
        await discovery?.catch(() => undefined);
        const entries = [...opened.entries()];
        const results = await Promise.allSettled(entries.map(([, {session}]) => session.dispose()));
        const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
        for (const id of [...unconfirmedStarts]) {
          try { await releaseFailedStart(id); } catch (error) { errors.push(error); }
        }
        for (const id of [...rejectedStarts.keys()]) {
          try { await releaseRejectedStart(id); } catch (error) { errors.push(error); }
        }
        try { await provider.dispose?.(); } catch (error) { errors.push(error); }
        // An unconfirmed native shutdown must keep its lease, even after directory shutdown.
        if (errors.length) throw new AggregateError(errors, `${displayName} shutdown could not be confirmed.`);
        // In-flight opens still own their leases until their own cleanup confirms exit.
        await Promise.all(entries.map(([, entry]) => entry.owner?.release()));
        for (const [id, entry] of entries) {
          if (leases.get(id) === entry.owner) leases.delete(id);
          if (opened.get(id) === entry) opened.delete(id);
        }
      })();
    },
    ...(provider.openChildSession ? { async openChild(parentNativeSessionId: string, nativeSessionId: string) {
      if (closed) throw new Error(`${displayName} directory is closed.`);
      return provider.openChildSession!(parentNativeSessionId, nativeSessionId);
    } } : {}),
  };
  return directory;
}
