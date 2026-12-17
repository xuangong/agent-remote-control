/**
 * The Controller's public shapes: what a provider registration, the runtime and the host offer and take. Types only; no behaviour.
 */
import type { OutboxHostCall, TeamHostCall } from '@orchardworks/agent-remote-protocol';
import type { DirectoryMutationEvidence } from '../directory-mutation.js';
import type { SessionSuccessionPorts, SessionExecutionRouting } from '../session-succession-service.js';
import type { NativePromptEditTarget } from '../local-succession-preparation.js';
import type { SessionSuccessionStore } from '../session-succession-store.js';
import type { SessionSuccessionContextStore } from '../session-succession-context.js';
import type { SessionSuccessionCoordinator } from '../session-succession.js';
import type { NativeSessionRef, TrustedSuccessionContext } from '@orchardworks/agent-remote-protocol';
import type { StateFiles } from '../state-file.js';
import type { HostStatusSources } from '../host-status.js';
import type { NativeOwnerIdentity, NativeHandoffGrant } from '../native-session-owner.js';
import type { HostExecutionPolicy } from '../execution-policy.js';
import type { OperationCacheOptions } from '@orchardworks/agent-session-runtime';
import type { AgentProviderAdapter, AgentSession, AgentSessionConfig, AgentSessionExtensions, AgentEmptyCreationResult, AgentPersistenceHandle, AgentSessionResumeOptions } from '@orchardworks/agent-provider-sdk';
import type { SessionStatePublisher } from '../session-state-publisher.js';
import type { SessionOutbox } from '../session-outbox.js';
import type { JournalPublisher, JournalPublisherDiagnostic } from '../publisher/journal-publisher.js';
import type { SessionCallerCatalog, SessionCallerEndpoint, SessionCallerStore, SessionHostAccessSource } from '../session-callers.js';
import type { SessionRefContext, SessionRefStore } from '../session-refs.js';
import type { SessionCaller, SessionCallResult } from '../session-routes.js';
import type { InputImageStoreOptions, InputResourceStoreOptions, AgentRemoteHttpResult, AgentRemoteRelay, RemoteHostControlRequest, RemoteSessionSummary, RemoteHostSessionLease, SessionWireOperationExecutor } from '@orchardworks/agent-session-runtime';

export interface AgentHostWorkspace { id: string; name: string; path: string }
/** What a directory knows of a session for an incident record: ownership, handoff, the native process and the other writers. Metadata only. */
export interface DirectoryIncidentFacts {
  ownership?: { kind: 'controller' | 'native_cli'; generation: string };
  handoff?: string;
  nativeProcess?: { alive: boolean; pid?: number; ageMs?: number; exitCode?: number; signal?: string; children: Array<{ pid: number; command: string }> };
  otherWriters?: Array<{ pid: number; ageMs?: number; command: string }>;
}
export interface AgentHostDirectory {
  readonly providerId: string;
  incidentFacts?(nativeSessionId: string): Promise<DirectoryIncidentFacts>;
  readonly listing?: import('../session-listing.js').HostSessionListing;
  sessionSummary?(nativeSessionId: string): Promise<RemoteSessionSummary | undefined>;
  readonly supportsSourceReferences?: boolean;
  /** Adapter-owned pre-effect promise for this exact create mode: the authoritative native reader ID
   * has nonempty trim, <=512 UTF-16 units and a valid same-controller/provider NativeSessionRef.
   * Must cover every selected downstream mode while create can run; mutable uncertified modes return false.
   * Independent of source-tool availability, projection certification and source-grant durability. */
  supportsBoundedSourceCreate?(input: Parameters<AgentHostDirectory['create']>[0]): Promise<boolean>;
  validateSessionRename?(nativeSessionId: string, title: string): Promise<void>;
  sessionTitle?(nativeSessionId: string): Promise<string | undefined>;
  renameSession?(nativeSessionId: string, title: string): Promise<string>;
  readonly supportsPromptEditing?: boolean;
  validatePromptEdit?(target: { nativeSessionId: string; turnId: string; messageId: string }): Promise<void>;
  supportsNativePrefix?(target: NativePromptEditTarget): Promise<boolean>;
  createNativePrefix?(target: NativePromptEditTarget, extensions: AgentSessionExtensions, evidence: DirectoryMutationEvidence | undefined, candidateKnown: (handle: AgentPersistenceHandle) => Promise<void>): Promise<AgentPersistenceHandle>;
  verifyNativePrefix?(target: NativePromptEditTarget, handle: AgentPersistenceHandle): Promise<void>;
  /** Active work uses tools served by the Controller process. */
  requiresController?(nativeSessionId: string): boolean;
  /** Must guarantee disposal only detaches this client's idle runtime connection. */
  canReleaseSession?(nativeSessionId: string): boolean;
  /** When this process last wrote to a session whose transcript something else has written to since; none when it did not diverge. */
  divergedAt?(nativeSessionId: string): number | undefined;
  /**
   * Checks a quiet session's transcript by its content now: true when it holds what something else wrote. `listedUpdatedAt` is the
   * transcript's update time a listing just read, which spares reading it again.
   */
  checkDivergence?(nativeSessionId: string, listedUpdatedAt?: number): Promise<boolean>;
  reconcileIdleSession?(nativeSessionId: string): Promise<boolean>;
  sessionReleased?(nativeSessionId: string): Promise<void> | void;
  sessionWorkspace?(nativeSessionId: string, handle?: AgentPersistenceHandle): Promise<string | undefined>;
  setSourceAccessCheck?(check: (nativeSessionId: string) => Promise<void>): void;
  /** What the sessions this directory creates and resumes may use of the Host; set only for adapters that apply it. */
  setSessionHostAccess?(source: SessionHostAccessSource): void;
  setSourceBindingReader?(reader: import('../session-reference.js').SourceBindingReader): void;
  /** Host validates committed ancestry; exact saved prefix handles may reconstruct preparation attachments. */
  setSourceReferenceAncestors?(resolve: (nativeSessionId: string, preparationHandle?: AgentPersistenceHandle) => Promise<readonly string[]>): void;
  sourceReferences?(): Promise<Array<{ nativeSessionId: string; sourceNativeSessionId: string }>>;
  /** The source a session references through the grant it holds or inherits; none for a session without one. */
  sourceReference?(nativeSessionId: string): Promise<import('../session-reference.js').SourceReferenceState | undefined>;
  /** Removes or restores a session's source reference; true when that changed it. */
  setSourceReferenceRemoved?(nativeSessionId: string, removed: boolean): Promise<boolean>;
  /** Native history copy only; role succession and task ownership are separate. */
  forkSession?(nativeSessionId: string): Promise<string>;
  list(): Promise<readonly RemoteSessionSummary[]> | readonly RemoteSessionSummary[];
  workspaces(): Promise<readonly AgentHostWorkspace[]> | readonly AgentHostWorkspace[];
  models?(): Promise<unknown> | unknown;
  create(input: Omit<AgentSessionConfig, 'sessionId'> & { workspaceId?: string; sourceNativeSessionId?: string; editNativeSessionId?: string; editTurnId?: string; editMessageId?: string }, evidence?: DirectoryMutationEvidence): Promise<string>;
  setSessionHandoffAdmission?(handler: (nativeSessionId: string, current: NativeOwnerIdentity, next: NativeOwnerIdentity) => NativeHandoffGrant): void;
  /** Called when a runtime's dispose did not finish and its process was ended by force; the runtime is gone by then. */
  setDisposeForcedHandler?(handler: (nativeSessionId: string) => void): void;
  /**
   * Ends the native process of the session's runtime on the owner's request, firmly (SIGTERM, then SIGKILL after `graceMs`), and forgets the runtime once the process is
   * confirmed gone, so the next `open` resumes the session from its transcript. Rejects, holding the runtime as it was, when the process cannot be confirmed gone.
   */
  endNativeProcess?(nativeSessionId: string, graceMs: number): Promise<'exited' | 'terminated' | 'killed'>;
  setSessionHandoffHandler?(handler: (nativeSessionId: string, next: NativeOwnerIdentity) => Promise<void>): void;
  open(nativeSessionId: string, options?: { takeOver?: string; extensions?: AgentSessionExtensions; nativeCreation?: AgentEmptyCreationResult; nativePrefix?: AgentPersistenceHandle; resumeHandle?: AgentPersistenceHandle; resumeOptions?: AgentSessionResumeOptions }): Promise<AgentSession>;
  openChild?(parentNativeSessionId: string, nativeSessionId: string): Promise<AgentSession>;
  close(): Promise<void> | void;
}
export interface AgentHostProviderRegistration {
  adapter: AgentProviderAdapter;
  directory: AgentHostDirectory;
  preservesWorkOnDisconnect?: boolean;
  /** Trust native permission controls without disabling Host workspace admission. */
  nativePermissionControl?: boolean;
  /** Version reported by the native CLI this registration runs. */
  nativeVersion?: string;
  /** The program this provider runs, as the Controller resolved it; shown on the computer's page. */
  nativeExecutable?: string;
}
export interface AgentHostRuntimeOptions {
  /** Trusted process configuration; never read from a create request. */
  controllerId?: string;
  /** Starts the 30 s background sample ring that bots read through the host status; the Controller process sets it, tests leave it off. */
  summarySampling?: boolean;
  /** The machine's CPU and memory as the Host status reports them, instead of this machine's: a test stack's Hosts report a steady machine, so the Relay's load rules see the same Host on any machine. */
  machine?: Pick<HostStatusSources, 'cpus' | 'memory'>;
  /** The sampling period in milliseconds; 30 000 unless a test shortens it. */
  summaryIntervalMs?: number;
  /** The uplink drops of the last 24 hours, for the stability in the summary; set by the host. */
  uplinkDrops?: () => ReadonlyArray<{ at: number; reason: string }>;
  registrations: readonly AgentHostProviderRegistration[];
  providerEnabled?: (providerId: string) => boolean;
  /** What the provider settings say about a provider: turned off, or unavailable and why; a refused request names it. */
  providerState?: (providerId: string) => { state: 'enabled' | 'disabled' | 'unavailable'; displayName?: string; reason?: string } | undefined;
  onRequestDiagnostic?: (diagnostic: AgentHostRequestDiagnostic) => void;
  /** Where incident records and the open log are kept, and the Controller version they name; absent, nothing is observed. */
  incidents?: { stateDir: string; controllerVersion: string; /** How long an open may stay open before it is reported as a hang (default 20 s). */ openHangMs?: number };
  /** Receives one summary per finished open or send (`session_open_completed`, `session_send_completed`). */
  onRequestSummary?: (summary: import('@orchardworks/agent-remote-protocol').SessionRequestSummary) => void;
  /** Receives one line when the person's choice for a chain was refused: its code, the cause of the turn and whether a chain was found; no content. */
  onApprovalRefused?: (note: { code: string; cause: 'person' | 'framed' | 'none'; chainFound: boolean }) => void;
  idleGraceMs?: number;
  idleReconcileMs?: number;
  /** The figures of the resident budget (`resident-budget.ts`): installed memory and pressure. Absent, and with no cap the owner set, nothing is released for the budget. */
  residentMemory?: () => Promise<import('./resident-budget.js').MemoryFacts | undefined>;
  /**
   * The native servers this Controller started or adopted that outlive a session (the managed OpenCode server and its supervisor, which an update keeps
   * running): listed in the process registry as `server`, so they are counted and shown.
   */
  nativeServers?: () => Promise<ReadonlyArray<{ pid: number; purpose: string; providerId?: string }>>;
  /** The resident keeper's timer; a test drives passes itself. */
  residentSchedule?: (pass: () => void, ms: number) => () => void;
  /**
   * Native process lifecycle (`native-processes/`): the launch marker this run gives its session CLIs, and the ports that read the process table and
   * the markers and end a process group. Absent (tests), nothing is reconciled and a stop ends no process beyond what the providers dispose.
   */
  nativeProcesses?: {
    marker: import('../native-processes/launch-marker.js').LaunchMarker;
    controllerPid: number;
    rows(): Promise<import('../native-processes/reconcile.js').ReconcileRow[]>;
    markers(pids: readonly number[]): Promise<Map<number, string>>;
    end(pid: number): Promise<import('../native-processes/end-group.js').EndOutcome>;
    /** The launch ledger: the session CLIs this run started, by pid and start time, so the next run ends exactly those a killed run left. */
    ledger?: import('../native-processes/reconciler.js').NativeReconcilerPorts['ledger'];
    graceMs?: number;
    schedule?(pass: () => void, ms: number): () => void;
    diagnostic?(line: string): void;
  };
  onSessionLifecycleDiagnostic?: (diagnostic: { event: 'session_idle_released' | 'session_idle_restored' | 'session_idle_reconciled'; agentId: string; providerId: string }) => void;
  /** Told what the journal publisher could not publish. The entries carry no conversation content. */
  onJournalDiagnostic?: (diagnostic: JournalPublisherDiagnostic) => void;
  shutdownTimeoutMs?: number;
  cancelTimeoutMs?: number;
  executionPolicy?: HostExecutionPolicy;
  operationCache?: OperationCacheOptions;
  team?: { stateDirectory: string; request?: (call: TeamHostCall) => Promise<unknown>; tickMs?: number;
    /** The Relay routes Team recipients across a generic succession of their session. */
    genericSuccession?(): boolean;
    /** The Relay runs tasks for this Controller's sessions. */
    tasks?(): boolean;
    /** The Relay answers this connection's Team polls with what changed since the last one. */
    teamDeltas?(): boolean };
  /** Internal wiring until provider readiness and product projection are certified together. */
  succession?: { controllerId: string; enrollment?: true } & ({
    stateDirectory: string;
    /** The role and context state files; the default is the disk under `stateDirectory`. `storeBytes` lowers the ceiling of one state file. */
    files?: { roles?: StateFiles; contexts?: StateFiles; storeBytes?: number };
    /** Adapter-owned evidence. No provider is inferred to support succession from idle status. */
    native?: Pick<SessionSuccessionPorts, 'supports' | 'supportsBoundedProjection' | 'createIdle' | 'reconcileDelivery'> & {
      inspect: (source: NativeSessionRef) => Promise<Omit<import('../local-succession-preparation.js').SuccessionReadiness, 'boundary' | 'inFlightInputs'>>;
    };
  } | {
    store: SessionSuccessionStore;
    contexts: SessionSuccessionContextStore;
    coordinator: SessionSuccessionCoordinator;
  });
  inputImages?: InputImageStoreOptions;
  inputResources?: InputResourceStoreOptions;
  /** Where each session's latest reply is kept across restarts; without it, replies are known only while this process runs. */
  sessionRepliesFile?: string;
  /** The directory where the transcript watcher keeps its cursors and the time it began (history-backfill.md); without it no transcript is followed. */
  transcriptWatcherDirectory?: string;
  /** The watcher's pace (poll and listing intervals, bytes a read); the defaults of `TRANSCRIPT_WATCHER_LIMITS` when absent. */
  transcriptWatcherLimits?: Partial<import('../publisher/transcript-watcher.js').TranscriptWatcherLimits>;
  /** Where the secret of stable resource ids is kept; without it resource ids are random per process. */
  resourceIdKeyFile?: string;
  /** Where the resources that stay readable across a restart are remembered; used only with `resourceIdKeyFile`. */
  resourceIdIndexFile?: string;
  /** Where the folders the Host owner allowed for every conversation's files are remembered; without it they last until the Controller stops. */
  allowedFoldersFile?: string;
  /** Delivers messages that waited on the Relay for this Host; receipts of claimed messages are kept in file. */
  outbox?: { file: string; request(call: OutboxHostCall): Promise<unknown> };
  /** Credentials through which sessions' shell commands reach this Controller as themselves. */
  sessionCallers?: { store: SessionCallerStore; endpoint: SessionCallerEndpoint; skills?: string; skillLibrary?: true; sessionBin?: string };
  /** The sessions each session refers to; without it, sessions have only their source. */
  sessionRefs?: SessionRefStore;
  /** This Host's identity at the Relay, once registered; session addresses start with it. */
  hostId?: () => Promise<string | undefined>;
  /** The website's origin, where session links open. */
  siteOrigin?: () => string | undefined;
}
export interface AgentHostRequestDiagnostic {
  event: 'host_request_started' | 'host_request_completed';
  requestId: string;
  operation: 'session_attach' | 'session_create' | 'catalog_read' | 'host_control';
  elapsedMs: number;
  status?: number;
  code?: string;
  /**
   * The native session an attach opens, so a repeating failure names its session. Like Codex request
   * diagnostics, the log carries a digest of the native identity rather than the identity itself.
   */
  providerId?: string;
  sessionRef?: string;
  /** The result repeats an earlier native start failure instead of starting the session again. */
  backoff?: true;
  /** The class and code of the error behind a generic failure; native error text can carry content, so it is never recorded. */
  cause?: string;
}
export interface AgentHostRuntime {
  /** Present when the Controller was configured with `incidents`. */
  readonly observability?: import('../observability/index.js').Observability;
  readonly executionRouting?: SessionExecutionRouting;
  /** Role routing, which Team recipients follow across every committed succession. */
  readonly roleRouting?: SessionExecutionRouting;
  readonly relay: AgentRemoteRelay;
  /**
   * `POST /remote/file-read`: a session's file read answered without its runtime, beside a resume in progress (message-links L16). The
   * body names the native session and carries the page's message; 200 carries the answer, 204 leaves the read to the session's stream.
   */
  fileRead(request: RemoteHostControlRequest): Promise<AgentRemoteHttpResult>;
  /** Session states the Relay shares with the owner's pages. */
  readonly sessionStates: SessionStatePublisher;
  /** Publishes the sessions of providers that declare journal support to their journals on the Relay. */
  readonly journals: JournalPublisher;
  /** Appends what every session's transcript gains to its journal as it is written; absent without `transcriptWatcherDirectory`. */
  readonly transcriptWatcher?: import('../publisher/transcript-watcher.js').TranscriptWatcher;
  /** The Host's sessions as session commands read them. */
  readonly sessionCatalog: SessionCallerCatalog;
  /** The sessions each session refers to, for session commands; absent without a reference store. */
  readonly sessionRefs?: SessionRefContext;
  /** Messages that waited on the Relay for this Host, delivered while the Relay acknowledges the outbox. */
  readonly outbox?: SessionOutbox;
  /** Answers one session command; forward sends requests naming other Hosts to them. */
  callSession(request: unknown, caller: SessionCaller, forward?: (hostId: string, request: Record<string, unknown>) => Promise<SessionCallResult>): Promise<SessionCallResult>;
  /** Answers one role command of the session that asks. */
  callRole(request: unknown, caller: SessionCaller): Promise<SessionCallResult>;
  addRegistration(registration: AgentHostProviderRegistration): void;
  control(request: RemoteHostControlRequest): Promise<AgentRemoteHttpResult>;
  enrollFromRelay(request: RemoteHostControlRequest, context: TrustedSuccessionContext): Promise<AgentRemoteHttpResult>;
  executeOperation(scope: string): SessionWireOperationExecutor;
  acquireSession(agentId: string): Promise<RemoteHostSessionLease | undefined>;
  setRelayConnected(connected: boolean): void;
  /** The complete set of this Host's sessions that pages show (`journal_shown`), as journal session keys; they stay resident. */
  sessionsShown(sessionKeys: readonly string[], warm?: import('@orchardworks/agent-remote-protocol').JournalWarm): void;
  /** What the person may be told of the keep-warm set: its limit and how many sessions are resident ahead of them. */
  warmView(): import('./warm-keeper.js').WarmView;
  /** What the fixed maintenance actions need of the runtime: the native processes it tracks, releasing a session, admission and what a diagnostics bundle reads. */
  teamStatus(): Promise<Record<string, unknown> | undefined>;
  maintenanceAccess: Omit<import('../maintenance/wiring.js').HostMaintenanceAccess, 'hostId'>;
  beginControllerRestart(): boolean;
  cancelControllerRestart(): void;
  resolveSession(agentId: string): ReturnType<AgentRemoteRelay['requireAgent']> | undefined;
  /** The provider and native session an agent is bound to, for observing a send. */
  sessionBinding(agentId: string): { providerId: string; nativeSessionId: string } | undefined;
  close(): Promise<void>;
}
/** A session's binding: the Controller-local handle of its runtime, and the native session it holds. */
export interface SessionBinding { agentId: string; providerId: string; nativeSessionId: string; parentNativeSessionId?: string }
