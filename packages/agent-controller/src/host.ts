import { readForkContext } from './fork-context.js';
import { TeamRuntime, type TeamRuntimeAccess } from './team.js';
import { freeMemoryShare, hostLoad, UNSUPPORTED, type JournalRelayMessage, type JournalWarm, type OutboxHostCall, type TeamHostCall } from '@orchardworks/agent-remote-protocol';
import { directoryNativeEffect, directoryOperationId } from './directory-mutation.js';
import { SessionSuccessionEnrollment } from './session-succession-enrollment.js';
import { SessionSuccessionService } from './session-succession-service.js';
import { SuccessionPreparationRejected } from './local-succession-preparation.js';
import { SessionSuccessionBoundary } from './session-succession-boundary.js';
import { type SessionSuccessionStore } from './session-succession-store.js';
import type { SessionSuccessionContextStore } from './session-succession-context.js';
import type { SessionSuccessionCoordinator } from './session-succession.js';
import { nativeSessionRefKey, type NativeSessionRef, type TrustedSuccessionContext } from '@orchardworks/agent-remote-protocol';
import { createBoundSessions } from './session-core/bound-sessions.js';
import type { HostProviderDiscovery } from './provider-discovery.js';
import { createCodexDaemonControl } from './codex-daemon-control.js';
import { RELAY_DIAGNOSTIC_PATH, parseRelayDiagnosticBatch, type RelayDiagnostic } from '@orchardworks/agent-remote-protocol/model';
import { createControllerUpdater } from './controller-update.js';
import type { ControllerIdentity, ControllerRelease, ControllerUpdateStatus } from '@orchardworks/agent-remote-protocol';
import { createAttachmentLedger } from './session-core/attachment-ledger.js';
import { createProviderRegistry } from './session-core/provider-registry.js';
import { createIdleSessions } from './idle-sessions.js';
import { createShownSessions } from './session-core/shown-sessions.js';
import { createOpenFailures } from './session-core/open-failures.js';
import { createWarmKeeper, parseWarmMembers } from './session-core/warm-keeper.js';
import { createResidentKeeper } from './session-core/resident-keeper.js';
import { residentBusy } from './session-core/resident-budget.js';
import { createNativeProcessRegistry } from './native-processes/registry.js';
import { createNativeReconciler } from './native-processes/reconciler.js';
import { formatLaunchMarker } from './native-processes/launch-marker.js';
import { createHostProcessReader, readProcessRows, sessionFigures } from './host-processes.js';
import { createHostSummary } from './host-summary.js';
import { trackedNativeProcesses } from './maintenance/tracked-processes.js';
import { createHostMaintenanceRuntime, type HostMaintenanceOptions } from './maintenance/wiring.js';
import { createHostStatusReader, hostStatusPaths } from './host-status.js';
import { createObservability } from './observability/index.js';
import { allowedWorkspace, protectHostDirectory } from './execution-policy.js';
import { SessionRoles } from './session-role-succession.js';
import { roleSessionConfig } from './role-session-creation.js';
import { headCommit } from './worktrees.js';
import { BotTools, botToolsGiven } from './bot-tools.js';
import { syncSkillLibrary, type LibrarySkill } from './skill-library.js';
import { botFiles } from './bot-files.js';
import { createControllerPreviews } from './previews.js';
import { createVscodeTunnelManager, type VscodeTunnelOptions } from './vscode-tunnel.js';
import { createOperationCache, OperationCacheError } from '@orchardworks/agent-session-runtime';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWriteFile } from '@orchardworks/agent-platform';
import { WorkInFlight } from './session-core/work-in-flight.js';
import { randomUUID } from 'node:crypto';
import { resolveAgentProviderBehaviour, type AgentSession, type AgentSessionConfig, type AgentSessionToolNamespace } from '@orchardworks/agent-provider-sdk';
import { type HostEnvironment } from '@orchardworks/agent-remote-protocol';
import { createSessionStatePublisher, liveSessionState, reportedSessionState, staleWaiting } from './session-state-publisher.js';
import { sessionRefOf } from './observability/index.js';
import { createSessionReplies } from './session-replies.js';
import { SessionOutbox } from './session-outbox.js';
import { createTerminalRefresh } from './publisher/terminal-refresh.js';
import { createAdmission } from './session-core/admission.js';
import { createSessionCatalog, catalogSessionStates } from './session-core/catalog.js';
import { handoffRefusal } from './session-core/family.js';
import * as lineage from './session-core/lineage.js';
import { bounded, json, parseBody, positiveTimeout } from './session-core/requests.js';
import type { DirectoryMutationEvidence } from './directory-mutation.js';
import type { AgentHostDirectory, AgentHostProviderRegistration, AgentHostRuntime, AgentHostRuntimeOptions, SessionBinding as Binding } from './session-core/types.js';
import { createUplinkFence } from './session-core/uplink-fence.js';
import { createUplinkDropWatch, type UplinkDropFacts } from './uplink-drops.js';
import { createAttachment } from './session-core/attachment.js';
import { createControlRoutes } from './session-core/control-routes.js';
import { createSessionCommands } from './session-core/session-commands.js';
import type { SessionCoreContext } from './session-core/context.js';
import { createSuccessionWiring } from './session-core/succession-wiring.js';
import { createJournalPublisher } from './publisher/journal-publisher.js';
import { createHostTranscriptWatcher } from './publisher/host-transcript-watcher.js';
import { loadResourceIdKey } from './resource-id-key.js';
import { FileResourceIdIndex } from './resource-id-index-file.js';
import { type SessionCallerCatalog } from './session-callers.js';
import { type SessionRefContext } from './session-refs.js';
import { type SessionCaller, type SessionCallResult } from './session-routes.js';
import { CliError } from './command-output.js';
import { createHostConversationFolders } from './host-conversation-folders.js';
import { hostPrivateFolders } from './provider-private-folders.js';
import { runHostRequest } from './host-command.js';
import { InputImageStore, InputResourceStore, createAgentRemoteRelay, createRemoteHostUplinkClient, type AgentRemoteHttpResult, type RemoteHostUplinkClientOptions, RemoteHostCatalog, type RemoteHostControlRequest, type RemoteHostUplinkClient, type RemoteHostUplinkDiagnostic, type SessionWireAgent, type SessionWireOperationExecutor } from '@orchardworks/agent-session-runtime';

export type { AgentHostDirectory, AgentHostProviderRegistration, AgentHostRequestDiagnostic, AgentHostRuntime, AgentHostRuntimeOptions, AgentHostWorkspace } from './session-core/types.js';

/** The Controller's host: the runtime of its sessions with the uplink, the updater and the processes around it. */
export interface AgentHostOptions extends AgentHostRuntimeOptions {
  providerDiscovery?: HostProviderDiscovery;
  codexDaemon?: { stateDir: string; restart(operationId: string): Promise<void> };
  /** The fixed maintenance actions (machine status, restart, end a process, diagnostics); a Controller without it does not declare the capability. */
  maintenance?: HostMaintenanceOptions;
  controller?: { identity: ControllerIdentity; stateDir: string; restart(version: string, clean?: boolean): void | Promise<void>;
    /** Where the update reads and installs a release; the defaults are GitHub and the Controller's package directory. */
    release?: (version: string) => Promise<ControllerRelease>; install?: (release: ControllerRelease, clean?: boolean) => Promise<void> };
  vscodeTunnel?: Omit<VscodeTunnelOptions, 'installationId'>;
  preview?: { stateDirectory: string; ttlMs?: number; protectedPorts?: number[]; diagnostic?(event: string): void };
  /** Owner-visible Controller failure signals; see controller-health.ts. */
  health?: { snapshot(): object };
  installationId: string;
  name: string;
  environment?: HostEnvironment;
  onRelayDiagnostics?: (entries: RelayDiagnostic[]) => void | Promise<void>;
  onDiagnostic?: (diagnostic: AgentHostUplinkDiagnostic) => void | Promise<void>;
  uplink: { url: string; remoteKey: string; onCredential?: (credential: string) => Promise<void> };
  /** The Controller's link to the Relay: builds the uplink client of one connection. A test plays the Relay's side with a fake. */
  uplinkClient?: (options: RemoteHostUplinkClientOptions) => RemoteHostUplinkClient;
  /** Sends a command naming another Host there, through the Relay as the signed-in command line. */
  forwardCommand?(scope: string, hostId: string, request: Record<string, unknown>): Promise<SessionCallResult>;
  /** A request to the Relay as the signed-in command line, for what only the Relay keeps. */
  relayRequest?(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<{ status: number; data: any }>;
}
/** `drop` holds, for a drop, the facts measured as it happened: event-loop stall, load, free memory, length of the connection that ended. */
export interface AgentHostUplinkDiagnostic extends RemoteHostUplinkDiagnostic { uplinkGeneration: number; drop?: UplinkDropFacts }
export interface AgentHost {
  readonly ready: Promise<{ hostId: string }>;
  controllerInfo(): Promise<{ identity: ControllerIdentity | undefined; status: ControllerUpdateStatus | undefined }>;
  updateController(version: string, operationId: string, clean?: boolean): Promise<ControllerUpdateStatus>;
  readonly sessionCatalog: SessionCallerCatalog;
  readonly sessionRefs?: SessionRefContext;
  /** Answers one resource command (session, group, host) from this Host's sockets; requests naming other Hosts go through the Relay. */
  command(scope: string, request: unknown, caller: SessionCaller): Promise<SessionCallResult>;
  readonly state: 'connecting' | 'registered' | 'disconnected' | 'rejected' | 'closed';
  replaceUplink(uplink: AgentHostOptions['uplink']): Promise<{ hostId: string }>;
  close(): Promise<void>;
}

/** The code a failed send is recorded under: the error's own code when it has one, else a general one. */
const sendFailureCode = (error: unknown): string => {
  const code = error && typeof error === 'object' && 'code' in error ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : 'send_failed';
};

export function createAgentHost(options: AgentHostOptions): AgentHost {
  if (options.succession?.enrollment && options.succession.controllerId !== options.installationId) throw new Error('Succession Controller identity must match the installed Controller.');
  const stateDirectory = options.preview?.stateDirectory ?? options.vscodeTunnel?.stateDirectory;
  const registeredHostId = async () => fence.closed || state !== 'registered' ? undefined : (await connection.client.ready).hostId;
  let uplinkUrl = options.uplink.url;
  const siteOrigin = () => { const url = new URL(uplinkUrl); url.protocol = url.protocol === 'ws:' ? 'http:' : 'https:'; return url.origin; };
  const runtime = createAgentHostRuntime({ ...options, uplinkDrops: () => drops.history(), hostId: registeredHostId, siteOrigin, ...(options.team ? { team: { ...options.team, request: (call: TeamHostCall) => connection.client.teamRequest(call),
    genericSuccession: () => connection.client.teamSuccession, tasks: () => connection.client.tasks === true } } : {}), controllerId: options.installationId,
    ...(options.inputImages ? {} : stateDirectory ? { inputImages: { directory: join(stateDirectory, 'input-images') } } : {}),
    ...(options.inputResources ? {} : stateDirectory ? { inputResources: { directory: join(stateDirectory, 'input-resources') } } : {}),
    ...(options.sessionRepliesFile || !stateDirectory ? {} : { sessionRepliesFile: join(stateDirectory, 'session-replies.json') }),
    ...(options.transcriptWatcherDirectory || !stateDirectory ? {} : { transcriptWatcherDirectory: join(stateDirectory, 'transcript-watcher') }),
    ...(options.resourceIdKeyFile || !stateDirectory ? {} : { resourceIdKeyFile: join(stateDirectory, 'resource-id.key') }),
    ...(options.resourceIdIndexFile || !stateDirectory ? {} : { resourceIdIndexFile: join(stateDirectory, 'resource-id-index.json') }),
    ...(options.allowedFoldersFile || !stateDirectory ? {} : { allowedFoldersFile: join(stateDirectory, 'allowed-folders.json') }),
    ...(stateDirectory ? { outbox: { file: join(stateDirectory, 'outbox-receipts.json'), request: (call: OutboxHostCall) => connection.client.outboxRequest(call) } } : {}) });
  options.providerDiscovery?.onRegistration(runtime.addRegistration);
  runtime.setRelayConnected(false);
  const maintenance = options.maintenance ? createHostMaintenanceRuntime(options.maintenance, { hostId: registeredHostId, ...runtime.maintenanceAccess }) : undefined;
  void maintenance?.settle();
  const updater = options.controller ? createControllerUpdater({ ...options.controller, beginRestart: runtime.beginControllerRestart, cancelRestart: runtime.cancelControllerRestart }) : undefined;
  const codexDaemon = options.codexDaemon ? createCodexDaemonControl(options.codexDaemon) : undefined;
  const previews = options.preview ? createControllerPreviews(options.preview) : undefined;
  const vscodeTunnel = options.vscodeTunnel ? createVscodeTunnelManager({ ...options.vscodeTunnel, installationId: options.installationId }) : undefined;
  // A send is observed under its operation id, which the page, the Relay and the Controller all carry.
  const observeSends = (execute: SessionWireOperationExecutor): SessionWireOperationExecutor => {
    const observability = runtime.observability;
    if (!observability) return execute;
    return ((agent, operation, work) => operation.kind !== 'send_message' || !/^[a-zA-Z0-9-]{1,80}$/.test(operation.operationId) ? execute(agent, operation, work)
      : observability.observeRequest({ requestId: operation.operationId, operation: 'send', agentId: agent.agentId, ...sendTarget(agent.agentId) },
        () => execute(agent, operation, work), outcome => 'error' in outcome ? { ok: false, code: sendFailureCode(outcome.error) } : { ok: true })) as SessionWireOperationExecutor;
  };
  const sendTarget = (agentId: string) => { const binding = runtime.sessionBinding(agentId); return binding ? { providerId: binding.providerId, nativeSessionId: binding.nativeSessionId } : {}; };
  let state: AgentHost['state'] = 'connecting';
  const fence = createUplinkFence();
  const drops = createUplinkDropWatch({ flapping: flapping => runtime.observability?.captureHostFlapping(flapping) });
  interface Connection { client: RemoteHostUplinkClient; superseded: boolean }
  let connection: Connection;
  const describeProviders = () => options.registrations.filter(item => options.providerEnabled?.(item.directory.providerId) !== false).map(({ adapter, directory }) => ({ providerId: adapter.descriptor.providerId, displayName: adapter.descriptor.displayName, ...(codexDaemon && adapter.descriptor.providerId === 'codex' ? { daemonControl: true as const } : {}), ...(directory.renameSession ? { sessionRename: true as const } : {}), ...(directory.supportsPromptEditing ? { promptEditing: true as const } : {}), ...(adapter.descriptor.sessionAccess?.readOnly ? { sessionAccess: { readOnly: true as const } } : {}), ...(adapter.descriptor.sessionGoals ? { sessionGoals: adapter.descriptor.sessionGoals } : {}),
    // References are an attribute of every session on a Host that keeps them, whatever created the session, and the
    // Host tells each session's agent when they change.
    ...(options.sessionRefs ? { sessionReferences: true as const, referenceNotes: true as const } : {}),
    // Session commands reach this Host through the Relay too.
    sessionCommands: true as const }));
  /** Every Host route, as the Relay and this computer's command line reach them. */
  const hostControl = async (request: RemoteHostControlRequest): Promise<AgentRemoteHttpResult> => request.path.startsWith('/remote/maintenance/') && maintenance ? ((await maintenance.control(request)) ?? { status: 404, body: '' }) : runtime.observability?.control(request) ?? (request.method === 'POST' && request.path === RELAY_DIAGNOSTIC_PATH ? receiveRelayDiagnostics(request.body, options.onRelayDiagnostics) : request.path === '/remote/controller-update' ? (async () => {
        try {
          if (request.method === 'GET') {
            if (!updater && !options.onRelayDiagnostics) return { status: 404, body: '' };
            // Health rides on the update status, which every Relay already forwards to the owner unchanged.
            return { status: 200, body: JSON.stringify({ ...(await updater?.status()), ...(options.onRelayDiagnostics ? { diagnosticDelivery: 4 } : {}),
              ...(options.health ? { health: options.health.snapshot() } : {}) }) };
          }
          if (!updater) return { status: 404, body: '' };
          const body = JSON.parse(request.body ?? '{}');
          return { status: 202, body: JSON.stringify(await updater.request(body.version, body.operationId)) };
        } catch (error) { return { status: 409, body: JSON.stringify({ error: error instanceof Error ? error.message : 'Controller update failed.',
          ...(request.method === 'GET' && options.onRelayDiagnostics ? { diagnosticDelivery: 4 } : {}) }) }; }
      })() : (request.path === '/remote/provider-settings' || request.path.split('?')[0] === '/remote/provider-executable') && options.providerDiscovery ? options.providerDiscovery.control(request) : request.path === '/remote/codex-daemon' && codexDaemon ? codexDaemon.control(request) : request.path.startsWith('/remote/vscode-tunnel') && vscodeTunnel ? vscodeTunnel.control(request)
        : request.path.startsWith('/remote/previews') && previews ? previews.control(request) : request.path === '/remote/file-read' ? runtime.fileRead(request) : runtime.control(request));
  const connect = (config: AgentHostOptions['uplink']): Connection => {
    uplinkUrl = config.url;
    runtime.setRelayConnected(false);
    runtime.journals.available(undefined);
    const current = fence.begin();
    return { superseded: false, client: (options.uplinkClient ?? createRemoteHostUplinkClient)({ relay: runtime.relay, installationId: options.installationId, name: options.name, environment: options.environment, controller: options.controller?.identity,
      ...(options.team ? { teamManagement: true, tasks: true,
        // A provider can be a coordinator's when its sessions get the task tools as the mode changes: during the session (live) or declared at creation.
        coordinatorProviders: options.registrations.filter(({ adapter }) => ['live', 'creation'].includes(adapter.descriptor.sessionExtensions?.toolNamespaces ?? '')).map(({ adapter }) => adapter.descriptor.providerId) } : {}),
      hostStatus: true, ...(options.summarySampling === true ? { hostSummary: true as const } : {}),
      ...(maintenance ? { maintenance: true as const, endProgram: true as const } : {}),
      ...(runtime.observability ? { incidents: true as const } : {}),
      ...(runtime.outbox ? { outbox: {
        onAvailable: (available: boolean) => { fence.whenCurrent(current, () => runtime.outbox!.setAvailable(available)); },
        onReady: () => { fence.whenCurrent(current, () => runtime.outbox!.wake()); } } } : {}),
      ...(options.succession?.enrollment ? { successionEnrollment: { control: runtime.enrollFromRelay } } : {}),
      // A Controller with no journal-capable provider does not ask for the grant, and a Relay without it never offers one.
      ...(runtime.journals.capable() ? { journal: {
        available: (writer: { send(json: string): void; historyStart?: true } | undefined) => { fence.whenCurrent(current, () => {
          runtime.journals.available(writer);
          // The watcher starts with the first grant of journals and tells each new connection from when it covers every chat.
          if (writer) { runtime.transcriptWatcher?.start(); runtime.transcriptWatcher?.reconnected(); }
        }); },
        receive: (message: JournalRelayMessage) => { fence.whenCurrent(current, () => runtime.journals.receive(message)); },
        shown: (sessionKeys: readonly string[], warm?: JournalWarm) => { fence.whenCurrent(current, () => runtime.sessionsShown(sessionKeys, warm)); }, warm: true as const, presenceActions: true as const, residentBudget: true as const } } : {}),
      sessionStates: runtime.sessionStates, earlyFileReads: true as const,
      providers: describeProviders(), ...(options.providerDiscovery ? { providerChanges: { current: describeProviders, subscribe: options.providerDiscovery.subscribe, executables: true as const } } : {}), url: config.url, remoteKey: config.remoteKey,
      onCredential: config.onCredential ? credential => fence.persistCredential(current, config.onCredential!, credential) : undefined,
      resolveSession: runtime.resolveSession, acquireSession: runtime.acquireSession, control: hostControl,
      operationExecutor: scope => observeSends(runtime.executeOperation(scope)),
      previews: previews ? { snapshot: previews.snapshot, subscribe: previews.subscribe, disconnected: previews.disconnected,
        registered: info => previews.registered({ ...info, url: config.url }) } : undefined,
      onDiagnostic: options.onDiagnostic || runtime.observability ? diagnostic => {
        const reason = diagnostic.reason ?? 'unknown';
        const drop = diagnostic.event === 'disconnected' ? drops.dropped({ reason, ...(diagnostic.connectionMs === undefined ? {} : { connectionMs: diagnostic.connectionMs }) }) : undefined;
        if (diagnostic.event === 'disconnected') runtime.observability?.noteUplinkDisconnect(reason);
        return options.onDiagnostic?.({ ...diagnostic, uplinkGeneration: current.generation, ...(drop ? { drop } : {}) });
      } : undefined,
      onStateChange(next) { fence.whenCurrent(current, () => { state = next; runtime.setRelayConnected(next === 'registered'); vscodeTunnel?.setRelayConnected(next === 'registered'); }); } }) };
  };
  connection = connect(options.uplink);
  const ready = connection.client.ready;
  let closePromise: Promise<void> | undefined;
  return {
    ready,
    get state() { return state; },
    sessionCatalog: runtime.sessionCatalog,
    ...(runtime.sessionRefs ? { sessionRefs: runtime.sessionRefs } : {}),
    async command(scope, request, caller) {
      if (scope === 'session') return runtime.callSession(request, caller, options.forwardCommand ? (hostId, forwarded) => options.forwardCommand!('session', hostId, forwarded) : undefined);
      if (scope === 'role') return runtime.callRole(request, caller);
      if (scope !== 'host') return { error: { code: 'invalid_request', message: `Unknown command group: ${scope}.` } };
      if (!request || typeof request !== 'object' || Array.isArray(request)) return { error: { code: 'invalid_request', message: 'The host command is invalid.' } };
      const command = request as Record<string, unknown>, hostId = await registeredHostId();
      // Choosing the program a coding agent runs is the owner's decision; a session's shell must not make it, here or on another Host.
      if (caller.kind === 'session' && command.command === 'providers' && command.action === 'path') return { error: { code: 'forbidden', message: 'Only the owner can choose the executable of a coding agent, not a session.' } };
      // A note edit made from the command line is the person's; a session records what it learned with update_host_note, under its own name.
      if (caller.kind === 'session' && command.command === 'note' && command.action === 'set') return { error: { code: 'forbidden', message: 'Only the owner can set a Host note from the command line; a session writes it with the update_host_note tool.' } };
      const named = typeof command.host === 'string' && !['self', 'local', hostId].includes(command.host) ? command.host : undefined;
      // Only the Relay keeps the account's Hosts; another Host is reached through it.
      if (named || command.command === 'list') {
        if (!options.forwardCommand) return { error: { code: 'host_unreachable', message: 'Other Hosts are reachable through the Relay only.' } };
        return options.forwardCommand('host', named ?? '', command);
      }
      const parse = (result: AgentRemoteHttpResult) => { try { return { status: result.status, data: result.body ? JSON.parse(String(result.body)) : {} }; } catch { return { status: result.status, data: {} }; } };
      return runHostRequest(command, {
        id: async () => hostId,
        host: async (method, path, body) => parse(await hostControl({ requestId: randomUUID(), method, path: `/remote/${path}`, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })),
        describe: async () => ({ ...(hostId ? { id: hostId } : {}), name: options.name, online: state === 'registered', providers: describeProviders(),
          ...(options.environment ? { environment: options.environment } : {}), ...(options.controller ? { controller: options.controller.identity } : {}),
          ...(updater ? { update: await updater.status() } : {}) }),
        relay: async (method, path, body) => {
          if (!options.relayRequest) throw new CliError('signed_out', 'The Relay is reached as the signed-in owner: run agent-remote-controller login first.');
          return options.relayRequest(method, path, body);
        },
      });
    },
    async controllerInfo() { return { identity: options.controller?.identity, status: await updater?.status() }; },
    async updateController(version, operationId, clean) {
      if (!updater || fence.closed) throw new Error('Controller updates are unavailable.');
      return updater.request(version, operationId, clean);
    },
    async replaceUplink(config) {
      if (fence.closed) throw new Error('Agent Host is closed.');
      const prior = connection;
      const requested = connect(config);
      connection = requested;
      prior.superseded = true;
      await prior.client.close();
      try { return await requested.client.ready; } catch (error) {
        if (requested.superseded) throw new Error('Agent Host uplink replacement was superseded.');
        throw error;
      }
    },
    close() { return closePromise ??= (async () => { fence.close(); drops.stop(); state = 'closed';
      maintenance?.stop();
      connection.superseded = true;
      await bounded(Promise.allSettled([updater?.close(), connection.client.close(), previews?.close(), vscodeTunnel?.close(), runtime.close()]), options.shutdownTimeoutMs ?? 5000);
    })(); },
  };
}

/** Browsers poll catalog revisions every few seconds; a full native listing can take seconds, so checks reuse one this recent. */
const catalogRevisionMaxAgeMs = 15_000;
/** The longest a session open waits for the first reconciliation to end what an earlier run left writing. */
const EARLIER_RUN_WAIT_MS = 10_000;


export function createAgentHostRuntime(options: AgentHostRuntimeOptions): AgentHostRuntime {
  if (options.executionPolicy) options = { ...options, registrations: options.registrations.map(registration => ({ ...registration,
    directory: protectHostDirectory(registration.directory, { ...options.executionPolicy!,
      lockPermissions: registration.nativePermissionControl ? false : options.executionPolicy!.lockPermissions }) })) };
  if (!options.registrations.length && !options.providerEnabled) throw new Error('Agent Host requires at least one provider registration.');
  const providers = createProviderRegistry(({ directory }) => new RemoteHostCatalog({ roots: directory.list, revisionMaxAgeMs: catalogRevisionMaxAgeMs }));
  const ledger = createAttachmentLedger();
  /** Every read of a provider's directory, whoever asks for it (the page's revision check, a listing, the state confirmation), passes the summaries to `listed`. */
  const observeListing = (registration: AgentHostProviderRegistration): AgentHostProviderRegistration => ({ ...registration, directory: new Proxy(registration.directory, {
    get(target, key) {
      // The owner's new sessions start in YOLO; a share recipient's request says otherwise. A Host that locks a provider's permissions keeps its policy.
      if (key === 'create') {
        const locked = !!options.executionPolicy?.lockPermissions && !registration.nativePermissionControl;
        return async (input: Parameters<AgentHostDirectory['create']>[0], evidence?: DirectoryMutationEvidence) => {
          const created = await target.create(locked ? input : { yolo: true, ...input }, evidence);
          recordLaunch(target, created);
          return created;
        };
      }
      // A CLI an earlier run of this Controller left writing is ended by the first reconciliation; an open waits for it (bounded), so the session's
      // writers are read only after it, and that CLI is never refused as a terminal outside the Controller (`native-processes/reconciler.ts` P4).
      if (key === 'open') return async (...args: Parameters<AgentHostDirectory['open']>) => {
        await earlierRunEnded();
        const opened = await target.open(...args);
        recordLaunch(target, args[0]);
        return opened;
      };
      if (key === 'list') return async () => {
        const summaries = await target.list();
        // A refresh never fails the listing it rides on.
        try { terminalRefresh.listed(target.providerId, summaries); } catch { /* The next listing tries again. */ }
        return summaries;
      };
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) });
  for (const registration of options.registrations) {
    providers.add(observeListing(registration));
  }
  /** Only providers whose adapters declare journal support are published; every other provider keeps today's forwarding. */
  const journals = createJournalPublisher({
    providers: () => providers.all()
      .filter(({ adapter, directory }) => adapter.journal !== undefined && options.providerEnabled?.(directory.providerId) !== false)
      .map(({ adapter }) => adapter.descriptor.providerId),
    rereadOrder: providerId => {
      const registration = providers.all().find(({ adapter }) => adapter.descriptor.providerId === providerId);
      return registration ? resolveAgentProviderBehaviour(registration.adapter.descriptor).reread.order : 'live';
    },
    ...(options.onJournalDiagnostic ? { diagnostic: options.onJournalDiagnostic } : {}),
  });
  const relayAdapters = options.registrations.map(({ adapter }) => ({
    descriptor: adapter.descriptor,
    ...(adapter.journal === undefined ? {} : { journal: adapter.journal }),
    async createSession(config: AgentSessionConfig) {
      const session = ledger.takeProjection(config.sessionId);
      if (!session) throw new Error('Agent Host projection session is unavailable.');
      return session;
    },
    resumeSession: adapter.resumeSession.bind(adapter),
  }));
  /** What the modules of the session core share; filled below, once every part it holds exists. */
  const ctx = {} as SessionCoreContext;
  const successionWiring = createSuccessionWiring(ctx);
  const successionConfig = options.succession;
  const nativeSuccession = successionConfig && 'stateDirectory' in successionConfig ? successionConfig.native : undefined;
  const successionService: SessionSuccessionService | undefined = successionConfig && 'stateDirectory' in successionConfig
    ? new SessionSuccessionService(successionConfig.stateDirectory, successionConfig.controllerId, {
      ...successionWiring.ports(),
    }, successionConfig.files) : undefined;
  const succession: { controllerId: string; store: SessionSuccessionStore; contexts: SessionSuccessionContextStore; coordinator: SessionSuccessionCoordinator } | undefined = successionService ? { controllerId: successionConfig!.controllerId, store: successionService.store, contexts: successionService.contexts, coordinator: successionService.coordinator }
    : successionConfig && 'store' in successionConfig ? successionConfig : undefined;
  const successionReady = Promise.all([succession?.store.ready, succession?.contexts.ready, successionService?.ready]);
  void successionReady.catch(() => undefined);
  const nativeRef = (binding: Pick<Binding, 'providerId' | 'nativeSessionId'>): NativeSessionRef => ({
    controllerId: succession?.controllerId ?? options.controllerId ?? 'local', providerId: binding.providerId, nativeSessionId: binding.nativeSessionId,
  });
  const operationCache = createOperationCache(options.operationCache);
  const successionBoundary: SessionSuccessionBoundary | undefined = succession ? new SessionSuccessionBoundary(succession.contexts,
    target => succession.coordinator.assertAdmission(target), target => {
      const role = succession.store.all().find(state => nativeSessionRefKey(state.role.current) === nativeSessionRefKey(target))?.role;
      return role ? { roleId: role.id, roleRevision: role.revision } : undefined;
    }, operationCache, assertHandoffState, target => succession.coordinator.assertReservation(target), target => !!originalCreation(target), async operationId => { await successionService?.reconcileFirstInput(operationId); }) : undefined;
  succession?.coordinator.setAdmission(successionBoundary!);
  const resourceIdKey = options.resourceIdKeyFile ? loadResourceIdKey(options.resourceIdKeyFile) : undefined;
  const privateFolders = hostPrivateFolders();
  const conversationFolders = createHostConversationFolders({ privateFolders, byAgent: id => sessions.byAgent(id), byNative: (provider, id) => sessions.byNative(provider, id),
    family: (provider, id) => sessions.family(provider, id), liveWorkingDirectory: id => liveAgent(id)?.snapshot().payload.runtimeInfo.cwd,
    startedBy: session => team?.startedBy(session) ?? [], directory: id => providers.get(id)?.directory, directories: () => providers.all().map(({ directory }) => directory),
    ...(options.executionPolicy ? { allowedWorkspaceRoots: options.executionPolicy.allowedWorkspaceRoots } : {}), ...(options.allowedFoldersFile ? { allowedFoldersFile: options.allowedFoldersFile } : {}) });
  const resourceIdIndex = resourceIdKey !== undefined && options.resourceIdIndexFile ? new FileResourceIdIndex(options.resourceIdIndexFile) : undefined;
  const relay = createAgentRemoteRelay({ providers: relayAdapters, ...(resourceIdKey === undefined ? {} : { resourceIdKey }), ...(resourceIdIndex ? { resourceIdIndex } : {}), operationCache, operationLifecycle: {
    settingIntent: (agent, accept) => successionBoundary ? successionBoundary.settingIntent(nativeRef(sessions.bindingOf(agent)), accept) : accept(),
    target: agent => { const binding = sessions.bindingOf(agent); return JSON.stringify([binding.providerId, binding.nativeSessionId]); },
    admit: () => { if (admission.draining) throw new OperationCacheError('controller_updating', 'Controller is updating. Reconnect before retrying.'); },
    beforeDispatch: agent => { if (succession) succession.coordinator.assertAdmission(nativeRef(sessions.bindingOf(agent))); },
    mutationTargets: agent => succession ? [nativeSessionRefKey(nativeRef(sessions.bindingOf(agent)))] : [],
    admission: (agent, _operation, _scope, entry) => {
      if (!successionBoundary || !succession) return () => {};
      const target = nativeRef(sessions.bindingOf(agent));
      try { succession.coordinator.assertAdmission(target); }
      catch (error) { throw new OperationCacheError('operation_rejected', error instanceof Error ? error.message : 'Session handoff admission is closed.'); }
      return successionBoundary.admit([target], entry.key);
    },
    run: (_agent, operation, scope, entry, work) => successionBoundary ? successionBoundary.run(operation, scope, work, entry) : work(),
    dispatch: async (agent, operation, scope, work) => {
      const result = await work();
      return successionBoundary ? successionBoundary.inputResult(nativeRef(sessions.bindingOf(agent)), operation, scope, result) : result;
    },
    retain: agent => idle.retain(sessions.bindingOf(agent).agentId),
    uncertain: agent => { ledger.markUncertain(sessions.bindingOf(agent).agentId); },
  }, conversationRoots: conversationFolders.roots, allowFolder: conversationFolders.allow, privateFolders, ...(options.inputImages ? { inputImageStore: new InputImageStore(options.inputImages) } : {}),
    ...(options.inputResources ? { inputResourceStore: new InputResourceStore(options.inputResources) } : {}) });
  const sessions = createBoundSessions(liveAgent);
  const liveSessionStates = () => sessions.live().flatMap(({ binding, agent }) => {
    const facts = agent.handoffAdmissionState(), state = reportedSessionState(facts);
    return state ? [{ providerId: binding.providerId, nativeSessionId: binding.nativeSessionId, state, ...(staleWaiting(facts) ? { staleWaiting: true as const } : {}) }] : [];
  });
  // Each open session's latest reply is read when its timeline moves, and remembered after it is released.
  const openFailures = createOpenFailures();
  const sessionReplies = createSessionReplies(options.sessionRepliesFile ? { file: options.sessionRepliesFile } : {});
  const sessionStates = createSessionStatePublisher({
    live: () => {
      for (const { binding, agent } of sessions.live()) sessionReplies.observe(binding, binding.agentId, agent);
      return liveSessionStates();
    },
    replies: session => sessionReplies.facts(session),
    remembered: () => sessionReplies.remembered().filter(session => options.providerEnabled?.(session.providerId) !== false),
    // A member the keeper gave up on cannot be opened either, even when no open said why.
    openFailures: session => openFailures.codeOf(session) ?? (warmKeeper.capped(`${session.providerId}:${session.nativeSessionId}`) ? 'session_attach_failed' : undefined),
    catalogs: () => providers.all().filter(({ directory }) => options.providerEnabled?.(directory.providerId) !== false)
      .map(({ directory }) => ({ providerId: directory.providerId, read: async () => catalogSessionStates(await directory.list()) })),
  });
  const hostProcesses = createHostProcessReader();
  /** The native processes this Controller started for its sessions, read from the providers' own records: every runtime that is resident, never only the first bindings. */
  const residentBindings = () => sessions.live().map(({ binding }) => binding);
  const trackedProcesses = (hostId: string | undefined) => trackedNativeProcesses({
    bindings: residentBindings,
    facts: async (providerId, nativeSessionId) => { const facts = await providers.get(providerId)?.directory.incidentFacts?.(nativeSessionId); const native = facts?.nativeProcess; return native ? { ...(native.pid === undefined ? {} : { pid: native.pid }), alive: native.alive, ...(native.ageMs === undefined ? {} : { ageMs: native.ageMs }) } : undefined; },
    titles: async providerId => new Map(((await providers.get(providerId)?.directory.list()) ?? []).map(item => [item.nativeSessionId, item.title] as const)),
  }, hostId);
  const hostStatus = createHostStatusReader({ ...options.machine, sessions: liveSessionStates, processes: () => hostProcesses.read(),
    paths: () => hostStatusPaths(async () => (await Promise.all(providers.all().filter(({ directory }) => options.providerEnabled?.(directory.providerId) !== false)
      .map(async ({ directory }) => (await directory.workspaces()).map(workspace => workspace.path)))).flat()) });
  // The background summary reads what the live status reads (one `ps`, one `vm_stat`); titles are re-read every five minutes, not every sample.
  const summaryTitles = new Map<string, { at: number; titles: Map<string, string> }>();
  const summaryTrackedProcesses = () => trackedNativeProcesses({
    bindings: residentBindings,
    facts: async (providerId, nativeSessionId) => { const native = (await providers.get(providerId)?.directory.incidentFacts?.(nativeSessionId))?.nativeProcess; return native ? { ...(native.pid === undefined ? {} : { pid: native.pid }), alive: native.alive } : undefined; },
    titles: async providerId => {
      const cached = summaryTitles.get(providerId);
      if (cached && Date.now() - cached.at < 300_000) return cached.titles;
      const titles = new Map(((await providers.get(providerId)?.directory.list()) ?? []).map(item => [item.nativeSessionId, item.title] as const));
      summaryTitles.set(providerId, { at: Date.now(), titles });
      return titles;
    },
  }, undefined);
  let processRows: { at: number; rows: Awaited<ReturnType<typeof readProcessRows>> } | undefined;
  const hostSummary = createHostSummary({
    machine: () => hostStatus.sample(),
    // The Windows process table costs a PowerShell run, so there it is read at most every two minutes.
    sessions: async () => {
      const gap = process.platform === 'win32' ? 120_000 : 0;
      if (!processRows || Date.now() - processRows.at >= gap) processRows = { at: Date.now(), rows: await readProcessRows() };
      const tracked = await summaryTrackedProcesses();
      return sessionFigures(processRows.rows, tracked.flatMap(item => item.alive ? [{ providerId: item.providerId, nativeSessionId: item.nativeSessionId, ...(item.title ? { title: item.title } : {}), pid: item.pid }] : []));
    },
    drops: () => options.uplinkDrops?.() ?? [],
    ...(options.summaryIntervalMs ? { intervalMs: options.summaryIntervalMs } : {}),
  });
  if (options.summarySampling === true) hostSummary.start();
  const pending = new Set<Promise<unknown>>();
  const idle = createIdleSessions({ graceMs: options.idleGraceMs, reconcileMs: options.idleReconcileMs });
  // Every native process this Controller started, and the releases by reason (`native-processes/registry.ts`).
  const nativeRegistry = createNativeProcessRegistry();
  const runtimeOptions: typeof options = { ...options, onSessionLifecycleDiagnostic: diagnostic => {
    if (diagnostic.event === 'session_idle_released') nativeRegistry.countRelease('idle');
    options.onSessionLifecycleDiagnostic?.(diagnostic);
  } };
  const shown = createShownSessions({ bindings: () => sessions.all(), show: idle.show });
  const cancelTimeoutMs = positiveTimeout(options.cancelTimeoutMs ?? 5000);
  const shutdownTimeoutMs = positiveTimeout(options.shutdownTimeoutMs ?? 5000);
  const admission = createAdmission();
  let closePromise: Promise<void> | undefined;
  const terminalRefresh = createTerminalRefresh({
    now: () => Date.now(),
    directory: providerId => providers.get(providerId)?.directory,
    bindings: () => sessions.all(),
    bindingOf: (providerId, nativeSessionId) => sessions.byNative(providerId, nativeSessionId),
    isLive: agentId => !!liveAgent(agentId),
    hasDemand: agentId => idle.hasDemand(agentId),
    expire: agentId => idle.expire(agentId),
    // Acquiring a session releases it first when its transcript diverged (`attachment.ts`), then attaches it again.
    reread: async agentId => { const lease = await acquireSession(agentId); lease?.release(); },
    granted: () => journals.granted(),
    stopped: () => admission.stopped,
    attachAndRelease: async agentId => { const lease = await acquireSession(agentId); lease?.release(); idle.expire(agentId); },
    releaseJournal: agentId => journals.release(agentId),
  });

  function assertHandoffState(target: NativeSessionRef, captured?: { epoch: string; seq: number }, allowMissing = false): void {
    const family = sessions.family(target.providerId, target.nativeSessionId);
    const own = family.find(binding => binding.nativeSessionId === target.nativeSessionId);
    const live = own && liveAgent(own.agentId);
    const refusal = handoffRefusal({ bound: !!own, own: live?.handoffAdmissionState(), ownCursor: live?.timelineCursor(), ...(captured ? { captured } : {}), allowMissing,
      children: family.filter(binding => binding !== own).map(child => liveAgent(child.agentId)?.handoffAdmissionState()),
      unsettledRecipient: !!team?.hasUnsettledRecipient(target) });
    if (refusal) throw new SuccessionPreparationRejected(refusal.code, refusal.message);
  }
  function mutationFamily(targets: readonly NativeSessionRef[]): NativeSessionRef[] {
    return [...new Map(targets.flatMap(target => [target, ...sessions.family(target.providerId, target.nativeSessionId).map(nativeRef)])
      .map(target => [nativeSessionRefKey(target), target] as const)).values()];
  }
  function directoryOperation<T>(scope: string, operationId: string, kind: string, targets: readonly NativeSessionRef[], parameters: unknown,
    dispatch: () => Promise<T>, validate?: () => Promise<void>): Promise<T> {
    const captured = mutationFamily(targets);
    const association = kind === 'relation_reserve';
    return operationCache.execute({ operationId: directoryOperationId([kind, operationId]), scope, kind,
      target: JSON.stringify(targets.map(nativeSessionRefKey)), parameters }, {
      mutationTargets: captured.map(nativeSessionRefKey), admit: entry => association
        ? successionBoundary?.admitAssociation(captured, entry.key) : successionBoundary?.admit(captured, entry.key),
      run: (entry, work) => successionBoundary ? successionBoundary.run({ operationId, kind: 'execute_command', parameters: {}, maximumResultBytes: 256 * 1024 }, scope, work, entry) : work(),
      validate, beforeDispatch: () => association ? successionBoundary?.recheckAssociation(captured) : successionBoundary?.recheck(captured), dispatch, maximumResultBytes: 256 * 1024,
    });
  }
  const originalCreation = (target: NativeSessionRef) => lineage.originalCreation(succession?.store, target);
  const originalNativePrefix = (target: NativeSessionRef) => lineage.originalNativePrefix(succession?.store, target);
  const genericSuccessionSource = (target: NativeSessionRef) => lineage.genericSuccessionSource(succession?.store, target);
  function tracked<T>(operation: Promise<T>): Promise<T> {
    pending.add(operation);
    void operation.finally(() => pending.delete(operation)).catch(() => undefined);
    return operation;
  }
  function liveAgent(agentId: string) {
    try { return relay.requireAgent(agentId); } catch { return undefined; }
  }
  function executeOperation(scope: string): SessionWireOperationExecutor {
    return relay.executeOperation(scope);
  }
  const { project, acquireSession } = createAttachment(ctx);
  const { create, control, controlRequest } = createControlRoutes(ctx);
  function addRegistration(value: AgentHostProviderRegistration): void {
    if (admission.stopped) throw new Error('Host cannot register a provider while stopping.');
    const id = value.adapter.descriptor.providerId;
    if (id !== value.directory.providerId || providers.has(id)) throw new Error('Invalid or duplicate provider registration.');
    const registration = options.executionPolicy ? { ...value, directory: protectHostDirectory(value.directory, {
      ...options.executionPolicy, lockPermissions: value.nativePermissionControl ? false : options.executionPolicy.lockPermissions,
    }) } : value;
    relay.registerProvider({ descriptor: value.adapter.descriptor,
      ...(value.adapter.journal === undefined ? {} : { journal: value.adapter.journal }),
      async createSession(config) { const session = ledger.takeProjection(config.sessionId); if (!session) throw new Error('Agent Host projection session is unavailable.'); return session; },
      resumeSession: value.adapter.resumeSession.bind(value.adapter),
    });
    const observed = observeListing(registration);
    providers.add(observed);
    successionWiring.bindProvider(observed);
  }
  const sessionCatalog: SessionCallerCatalog = createSessionCatalog({
    providerIds: () => providers.ids(),
    enabled: providerId => options.providerEnabled?.(providerId) !== false,
    catalog: providerId => providers.catalog(providerId),
    directory: providerId => providers.get(providerId)?.directory,
    adapter: providerId => providers.require(providerId).adapter,
    runtimeState: (providerId, nativeSessionId) => {
      const binding = sessions.byNative(providerId, nativeSessionId), live = binding && liveAgent(binding.agentId);
      return live?.handoffAdmissionState();
    },
  });
  const { callSession, callRole, sessionRefs } = createSessionCommands(ctx, options);
  const automationAccess: TeamRuntimeAccess = {
    controllerId: successionConfig?.controllerId ?? options.controllerId ?? 'local',
    sessionRouting: successionService?.executionRouting ?? {
      resolve: anchor => ({ anchor, target: anchor, operationIds: [] }),
      assertCurrent: (anchor, actual) => { if (admission.stopped || nativeSessionRefKey(anchor) !== nativeSessionRefKey(actual)) throw new Error('Execution recipient is unavailable.'); },
    },
    available: () => !admission.stopped,
    supportedProviders: () => providers.all().filter(({ adapter }) => options.providerEnabled?.(adapter.descriptor.providerId) !== false
      && adapter.descriptor.sessionExtensions?.instructions && adapter.descriptor.sessionExtensions?.tools).map(({ adapter }) => adapter.descriptor.providerId),
    resident: (providerId, nativeSessionId) => { const binding = sessions.byNative(providerId, nativeSessionId); return !!binding && !!liveAgent(binding.agentId); },
    // The directory carries the Host's execution policy, so a workspace outside it is refused here as an open would be.
    async workspace(providerId, nativeSessionId) {
      if (admission.stopped || options.providerEnabled?.(providerId) === false) throw new Error('Session provider is unavailable.');
      return providers.require(providerId).directory.sessionWorkspace?.(nativeSessionId);
    },
    async acquire(providerId, nativeSessionId) {
      if (admission.stopped || options.providerEnabled?.(providerId) === false) throw new Error('Session provider is unavailable.');
      const binding = await tracked(project(providerId, randomUUID(), nativeSessionId));
      const lease = await acquireSession(binding.agentId);
      if (!lease) throw new Error('Native session is unavailable.');
      try { if (options.executionPolicy) await allowedWorkspace(options.executionPolicy, lease.agent.snapshot().payload.runtimeInfo.cwd); }
      catch (error) { lease.release(); throw error; }
      return lease;
    },
    async create(providerId, creation, extensions) {
      const config = roleSessionConfig(providers.require(providerId).adapter.descriptor, creation, extensions);
      return directoryNativeEffect(successionBoundary?.currentEntry(), successionBoundary?.currentEntry()?.targets ?? [], evidence => providers.require(providerId).directory.create(config, evidence));
    },
    // A seat never used again (an ended task, a one-shot run) ends its runtime now (`team.ts`).
    async releaseNow(providerId, nativeSessionId) {
      const binding = sessions.byNative(providerId, nativeSessionId);
      if (!binding || !liveAgent(binding.agentId)) return;
      await idle.releaseNow(binding.agentId);
      nativeRegistry.countRelease('one_shot');
    },
    execute: executeOperation('host:team'),
  };
  const team: TeamRuntime | undefined = options.team?.request ? new TeamRuntime(options.team.stateDirectory, {...automationAccess, sessionRouting: successionService?.roleRouting ?? automationAccess.sessionRouting!,
    genericSuccession: () => !!successionService && options.team?.genericSuccession?.() === true,
    tasks: () => options.team?.tasks?.() === true,
    toolNamespaces: providerId => !!providers.require(providerId).adapter.descriptor.sessionExtensions?.toolNamespaces,
    readOnlyProviders: () => automationAccess.supportedProviders().filter(providerId => providers.require(providerId).adapter.descriptor.sessionAccess?.readOnly),
    // A temporary bot uses every bot's tools; they exist once the worker support below does, before any seat attaches.
    botTools: (actual, kind): AgentSessionToolNamespace => workerSupport!.namespace(actual, false, kind),
  }, options.team.request, options.team.tickMs) : undefined;
  const roles = new SessionRoles(team ? [team] : []);
  // A message that waited for this Host goes to the session that carries its conversation now, through the same access as roles.
  const outbox = options.outbox ? new SessionOutbox({ file: options.outbox.file, request: options.outbox.request, access: {
    available: automationAccess.available,
    route: target => {
      try {
        const resolved = automationAccess.sessionRouting!.resolve({ controllerId: automationAccess.controllerId, ...target }).target;
        return resolved.controllerId === automationAccess.controllerId ? { providerId: resolved.providerId, nativeSessionId: resolved.nativeSessionId } : target;
      } catch { return target; }
    },
    acquire: automationAccess.acquire,
  } }) : undefined;
  const sessionDirectory = async (ref: NativeSessionRef): Promise<string | undefined> => {
    const lease = await automationAccess.acquire(ref.providerId, ref.nativeSessionId);
    try { return lease.agent.snapshot().payload.runtimeInfo.cwd; } finally { lease.release(); }
  };
  // Bots' main-session work that a restart would end, kept beside the Team seats (sub-session results R9).
  const workFile = options.team ? join(options.team.stateDirectory, 'work-in-flight.json') : undefined;
  const workInFlight = workFile ? new WorkInFlight({ read: () => readFile(workFile, 'utf8').catch(error => { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }),
    write: async text => { await mkdir(options.team!.stateDirectory, { recursive: true, mode: 0o700 }); await atomicWriteFile(workFile, text); } }) : undefined;
  const workerSupport: BotTools | undefined = options.team?.request ? new BotTools({ request: options.team.request, ...(workInFlight ? { work: workInFlight } : {}),
    running: ref => { const binding = sessions.byNative(ref.providerId, ref.nativeSessionId), live = binding && liveAgent(binding.agentId); return !!live && live.snapshot().payload.activeTurn !== null; }, ...(options.sessionCallers?.skills && options.sessionCallers.skillLibrary ? { library: (skills: readonly LibrarySkill[]) => syncSkillLibrary(options.sessionCallers!.skills!, skills).then(() => undefined) } : {}), tasks: () => options.team?.tasks?.() === true, answering: ref => team?.answering(ref) === true, workerSeat: ref => team?.workerSeat(ref), ownWorktree: ref => team?.ownWorktree(ref),
    approvalRefused: ({ ref, ...note }) => { options.onApprovalRefused?.(note); observability?.captureApprovalRefused(ref, note); },
    takesTools: ref => {
      const binding = sessions.byNative(ref.providerId, ref.nativeSessionId);
      return botToolsGiven({ capability: providers.require(ref.providerId).adapter.descriptor.sessionExtensions?.toolNamespaces,
        applied: binding ? ledger.workerToolsApplied(binding.agentId) : 'none', isBot: workerSupport?.tools(ref) === 'tasks' });
    },
    answer: async (ref, requestId, response) => {
      const lease = await automationAccess.acquire(ref.providerId, ref.nativeSessionId);
      try { await lease.agent.respondToInteraction(requestId, response); } finally { lease.release(); }
    },
    title: async ref => await providers.require(ref.providerId).directory.sessionTitle?.(ref.nativeSessionId),
    goal: async ref => {
      const lease = await automationAccess.acquire(ref.providerId, ref.nativeSessionId);
      try { return lease.agent.snapshot().payload.runtimeInfo.goal; } finally { lease.release(); }
    },
    models: async ref => {
      const lease = await automationAccess.acquire(ref.providerId, ref.nativeSessionId);
      try { return lease.agent.snapshot().payload.runtimeInfo.settings?.find(setting => setting.id === 'model' && setting.category === 'model')?.options.map(option => option.value); } finally { lease.release(); }
    },
    head: async ref => {
      const cwd = await sessionDirectory(ref);
      if (!cwd) throw new Error('This session\'s working directory is unknown.');
      return headCommit(cwd);
    },
    files: botFiles(sessionDirectory),
    fork: async (ref, turns) => {
      const lease = await automationAccess.acquire(ref.providerId, ref.nativeSessionId);
      try { return await readForkContext({ agentId: lease.agent.agentId, capabilities: lease.agent.snapshot().payload.capabilities, fetchTimeline: request => lease.agent.fetchTimeline(request) }, ref, turns, () => new Date().toISOString()); }
      finally { lease.release(); }
    },
    readOnly: providerId => !!providers.get(providerId)?.adapter.descriptor.sessionAccess?.readOnly,
    patch: async (ref): Promise<string | undefined> => team?.patchFor(ref),
    read: async (ref, request) => {
      const lease = await automationAccess.acquire(ref.providerId, ref.nativeSessionId);
      try { return (await lease.agent.fetchTimeline({ requestId: randomUUID(), agentId: lease.agent.agentId, ...request })).payload; }
      finally { lease.release(); }
    } }) : undefined;
  workerSupport?.onChange(() => { void successionWiring.applyWorkerTools().catch(() => undefined); });
  const workerSupportTimer = workerSupport ? setInterval(() => { if (!admission.closed) void workerSupport.refresh(automationAccess.controllerId).catch(() => undefined); }, options.team?.tickMs ?? 3000) : undefined;
  workerSupportTimer?.unref?.();
  const enrollment = successionService ? new SessionSuccessionEnrollment(successionService, successionConfig!.controllerId, () => providers.all(), source => successionWiring.authorizeSuccessionRead(source, source), directoryOperation) : undefined;
  const enrollFromRelay = async (request: RemoteHostControlRequest, context: TrustedSuccessionContext) => {
    if (!options.succession?.enrollment || !enrollment || admission.stopped) return json(403, { code: 'succession_enrollment_unavailable', error: 'Trusted succession enrollment is unavailable.' });
    if (request.path === '/remote/create') {
      if (request.method !== 'POST' || context.installationId !== successionConfig!.controllerId) return json(403, { code: 'succession_enrollment_unavailable', error: 'Succession Controller authority does not match.' });
      return control(request, structuredClone(context));
    }
    return enrollment.control(request, context);
  };
  const observability = options.incidents ? createObservability({ stateDir: options.incidents.stateDir, controllerVersion: options.incidents.controllerVersion, emit: options.onRequestSummary,
    ...(options.incidents.openHangMs ? { deadlines: { session_attach: options.incidents.openHangMs } } : {}),
    facts: {
      session(target) {
        const binding = target.agentId ? sessions.byAgent(target.agentId) : target.providerId && target.nativeSessionId ? sessions.byNative(target.providerId, target.nativeSessionId) : undefined;
        const agentId = binding?.agentId ?? target.agentId;
        const live = agentId ? liveAgent(agentId) : undefined;
        const pending = (live?.snapshot() as { pendingInteractions?: Array<{ requestId: string }> } | undefined)?.pendingInteractions ?? [];
        return { pendingInteractionIds: pending.map(request => request.requestId).slice(0, 20), ...(live ? { claimedInteractionIds: live.claimedInteractions().slice(0, 20) } : {}),
          ...(agentId ? { releasing: idle.isReleasing(agentId), uncertain: ledger.isUncertain(agentId) } : {}) };
      },
      async nativeProcess(target) {
        const directory = target.providerId ? providers.all().find(registered => registered.directory.providerId === target.providerId)?.directory : undefined;
        const facts = target.nativeSessionId ? await directory?.incidentFacts?.(target.nativeSessionId) : undefined;
        return facts ? { nativeProcess: facts.nativeProcess, otherWriters: facts.otherWriters } : undefined;
      },
      provider(target) {
        const registration = options.registrations.find(item => item.adapter.descriptor.providerId === target.providerId);
        return registration ? { ...(registration.nativeExecutable ? { path: registration.nativeExecutable } : {}), ...(registration.nativeVersion ? { version: registration.nativeVersion } : {}) } : undefined;
      },
    } }) : undefined;
  // The ranked keep-warm set the Relay sends keeps its members resident ahead of the person (`session-core/warm-keeper.ts`).
  let relayConnected = false;
  const warmBinding = (member: { providerId: string; nativeSessionId: string }) => sessions.byNative(member.providerId, member.nativeSessionId);
  /** Whether the provider says nothing runs in a runtime between turns: false while work its CLI started runs (background tasks, subagents). */
  const nativeQuiet = (binding: { providerId: string; nativeSessionId: string }): boolean | undefined => {
    const directory = providers.get(binding.providerId)?.directory;
    return directory?.canReleaseSession ? directory.canReleaseSession(binding.nativeSessionId) : undefined;
  };
  const warmKeeper = createWarmKeeper({
    now: () => Date.now(),
    usable: () => relayConnected && !admission.closed,
    resident: member => { const binding = warmBinding(member); return !!binding && !!liveAgent(binding.agentId); },
    busy: member => { const binding = warmBinding(member); const agent = binding && liveAgent(binding.agentId); return !!binding && residentBusy({ state: agent ? liveSessionState(agent.handoffAdmissionState()) : undefined, quiet: nativeQuiet(binding) }); },
    attach: async member => {
      if (options.providerEnabled?.(member.providerId) === false) throw new Error('The provider is disabled.');
      await tracked(project(member.providerId, warmBinding(member)?.agentId ?? member.agentId, member.nativeSessionId));
    },
    exempt: keys => shown.warm(keys),
    release: member => { const binding = warmBinding(member); if (binding) idle.expire(binding.agentId); },
    releaseNow: member => { const binding = warmBinding(member); if (binding) void idle.releaseNow(binding.agentId).catch(() => undefined); },
    pressure: () => {
      const now = hostSummary.read()?.now;
      return { overloaded: hostLoad({ memory: now?.memory, cpu: now?.cpu === undefined ? undefined : { usage: now.cpu } }) === 'overloaded', ...(freeMemoryShare({ memory: now?.memory }) === undefined ? {} : { freeShare: freeMemoryShare({ memory: now?.memory })! }),
        ...(residentKeeper.hold() ? { hold: true } : {}) };
    },
    cap: () => residentKeeper.cap() ?? Number.MAX_SAFE_INTEGER,
    incident: event => { observability?.captureWarmFailed({ providerId: event.providerId, nativeSessionId: event.nativeSessionId, sessionRef: sessionRefOf(event.nativeSessionId) }); },
  });
  // The Host's resident budget (`session-core/resident-keeper.ts`): a cap from its memory or the owner's choice, pressure from swap and the compressor.
  let configuredResidentCap: number | undefined;
  const residentKeeper = createResidentKeeper({
    usable: () => relayConnected && !admission.closed,
    memory: () => options.residentMemory?.() ?? Promise.resolve(undefined),
    configuredCap: () => configuredResidentCap,
    // A child projection shares its parent's runtime, so only sessions of their own count.
    runtimes: () => sessions.live().filter(({ binding }) => !binding.parentNativeSessionId).map(({ binding, agent }) => {
      const state = liveSessionState(agent.handoffAdmissionState()), key = `${binding.providerId}:${binding.nativeSessionId}`, rank = warmKeeper.rank(key);
      // A runtime a page shows or something holds is the one the person or a bot is using: the budget never takes it.
      return { key: binding.agentId, busy: residentBusy({ state, quiet: nativeQuiet(binding) }), ...(idle.isReleasing(binding.agentId) ? { kept: true } : {}), ...(idle.hasDemand(binding.agentId) ? { inUse: true } : {}),
        ...(rank === undefined ? {} : { warmRank: rank }), lastUsedAt: idle.lastUsed(binding.agentId) ?? performance.now() };
    }),
    async release(agentId, reason, warm) {
      const binding = sessions.byAgent(agentId);
      if (!binding) return;
      if (warm) { if (!warmKeeper.yield(`${binding.providerId}:${binding.nativeSessionId}`)) return; }
      else await idle.releaseNow(agentId);
      nativeRegistry.countRelease(reason);
    },
    ...(options.residentSchedule ? { schedule: options.residentSchedule } : {}),
  });
  /** The registry's session entries follow what the providers record of the resident runtimes. */
  async function syncNativeRegistry(): Promise<void> {
    const entries = await Promise.all(residentBindings().filter(binding => !binding.parentNativeSessionId).map(async binding => {
      const facts = (await providers.get(binding.providerId)?.directory.incidentFacts?.(binding.nativeSessionId).catch(() => undefined))?.nativeProcess;
      if (!facts?.alive || facts.pid === undefined) return undefined;
      const oneShot = team?.oneShot(binding.providerId, binding.nativeSessionId);
      return { pid: facts.pid, kind: oneShot ? 'one_shot' as const : 'session' as const, purpose: oneShot === 'triage' ? 'work triage' : oneShot === 'review' ? 'self-review' : `${binding.providerId} session`,
        providerId: binding.providerId, nativeSessionId: binding.nativeSessionId, startedAt: Date.now() - (facts.ageMs ?? 0),
        ...(options.nativeProcesses ? { marker: formatLaunchMarker(options.nativeProcesses.marker) } : {}) };
    }));
    nativeRegistry.syncSessions(entries.filter(entry => entry !== undefined));
    if (options.nativeServers) {
      const servers = await options.nativeServers().catch(() => undefined);
      if (servers) {
        for (const entry of nativeRegistry.list()) if (entry.kind === 'server' && !servers.some(server => server.pid === entry.pid)) nativeRegistry.unregister(entry.pid);
        for (const server of servers) if (!nativeRegistry.has(server.pid)) nativeRegistry.register({ pid: server.pid, kind: 'server', purpose: server.purpose, ...(server.providerId ? { providerId: server.providerId } : {}), startedAt: Date.now() });
      }
    }
  }
  // Reconciliation by parent pid and launch marker, and a stop that leaves no child (`native-processes/reconciler.ts`).
  const nativeProcesses = options.nativeProcesses;
  const reconciler = nativeProcesses ? createNativeReconciler({
    controllerPid: nativeProcesses.controllerPid, marker: nativeProcesses.marker, registry: nativeRegistry, now: () => Date.now(),
    rows: async () => { await syncNativeRegistry(); return nativeProcesses.rows(); },
    markers: pids => nativeProcesses.markers(pids), end: pid => nativeProcesses.end(pid),
    ...(nativeProcesses.ledger ? { ledger: nativeProcesses.ledger } : {}),
    ...(nativeProcesses.graceMs === undefined ? {} : { graceMs: nativeProcesses.graceMs }),
    ...(nativeProcesses.schedule ? { schedule: nativeProcesses.schedule } : {}),
    diagnostic: event => { try { nativeProcesses.diagnostic?.(JSON.stringify({ ...event, at: new Date().toISOString() })); } catch { /* Logging never changes what is ended. */ } },
  }) : undefined;
  reconciler?.start();
  /** A CLI goes into the launch ledger as it starts: after each open or create, the process the provider started for the session is recorded. */
  function recordLaunch(directory: AgentHostDirectory, nativeSessionId: string): void {
    if (!reconciler || !nativeProcesses?.ledger) return;
    void (async () => {
      const pid = (await directory.incidentFacts?.(nativeSessionId).catch(() => undefined))?.nativeProcess?.pid;
      await reconciler.record(pid === undefined ? [] : [pid]);
    })().catch(() => undefined);
  }
  /** The first reconciliation, bounded: a pass that hangs on the process table delays an open by at most `EARLIER_RUN_WAIT_MS`. */
  function earlierRunEnded(): Promise<void> {
    if (!reconciler) return Promise.resolve();
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([reconciler.earlierRunEnded(), new Promise<void>(resolve => { timer = setTimeout(resolve, EARLIER_RUN_WAIT_MS); timer.unref?.(); })])
      .finally(() => clearTimeout(timer));
  }
  /** What the computer's page shows of the native processes: resident runtimes against the cap, processes by kind, releases by reason. */
  async function residentStatus() {
    await syncNativeRegistry().catch(() => undefined);
    const view = residentKeeper.view();
    return { ...(view.cap === undefined ? {} : { cap: view.cap }), resident: view.resident, pressure: view.pressure, hold: view.hold,
      kinds: nativeRegistry.counts(), releases: nativeRegistry.releases(),
      processes: nativeRegistry.list().slice(0, 64).map(entry => ({ pid: entry.pid, kind: entry.kind, purpose: entry.purpose, ...(entry.providerId ? { providerId: entry.providerId } : {}), ageMs: Math.max(0, Date.now() - entry.startedAt) })) };
  }
  Object.assign(ctx, {
    ...(observability ? { observability } : {}),
    options: runtimeOptions, admission, relay, sessions, idle, shown, openFailures, operationCache, hostStatus, hostSummary, cancelTimeoutMs, successionReady, successionService, succession, successionBoundary,
    team, enrollment, sessionRefs, roles, workerSupport, ledger, successionConfig, nativeSuccession,
    providers, journals, terminalRefresh, automationAccess, sessionCatalog, create, controlRequest, genericSuccessionSource,
    nativePrefixExtensions: successionWiring.nativePrefixExtensions,
    liveAgent, nativeRef, mutationFamily, directoryOperation, tracked, project, callSession, authorizeSuccessionRead: successionWiring.authorizeSuccessionRead,
    workerExtensions: successionWiring.workerExtensions, markShared: successionWiring.markShared, originalCreation, originalNativePrefix, assertHandoffState, acquireSession,
  } satisfies SessionCoreContext);
  for (const value of providers.all()) successionWiring.bindProvider(value);
  const transcriptWatcher = options.transcriptWatcherDirectory ? createHostTranscriptWatcher({
    directory: options.transcriptWatcherDirectory, ...(options.transcriptWatcherLimits ? { limits: options.transcriptWatcherLimits } : {}), journals,
    registrations: () => providers.all().filter(({ directory }) => options.providerEnabled?.(directory.providerId) !== false),
  }) : undefined;
  // A file read needs no runtime: it is answered from the conversation's folders while the session's runtime comes back (message-links L16).
  const fileRead = async (request: RemoteHostControlRequest): Promise<AgentRemoteHttpResult> => {
    if (request.method !== 'POST' || !request.sessionId) return json(400, { error: 'A session is required.', code: 'invalid_request' });
    let body: Record<string, unknown>;
    try { body = parseBody(request.body); } catch { return json(400, { error: 'Remote Host body is invalid.', code: 'invalid_request' }); }
    const { providerId, nativeSessionId, message } = body;
    if (typeof providerId !== 'string' || typeof nativeSessionId !== 'string' || typeof message !== 'string') return json(400, { error: 'A native session and a message are required.', code: 'invalid_request' });
    const answer = await relay.earlyFileRead!(request.sessionId, message, () => conversationFolders.rootsOf({ providerId, nativeSessionId })).catch(() => undefined);
    return answer === undefined ? { status: 204, body: '' } : { status: 200, body: answer };
  };
  return { ...(observability ? { observability } : {}), relay, fileRead, sessionStates, journals, ...(transcriptWatcher ? { transcriptWatcher } : {}), sessionCatalog, callSession, callRole, ...(sessionRefs ? { sessionRefs } : {}), ...(outbox ? { outbox } : {}), executionRouting: successionService?.executionRouting, roleRouting: successionService?.roleRouting, addRegistration, control: request => control(request), enrollFromRelay, executeOperation, acquireSession, setRelayConnected: (connected: boolean) => { idle.setConnected(connected); relayConnected = connected; if (connected) warmKeeper.tick(); },
    sessionsShown: (sessionKeys, warm) => { shown.update(sessionKeys); if (warm) {
      configuredResidentCap = warm.residentCap;
      warmKeeper.update({ members: parseWarmMembers(warm.members), limit: warm.limit });
      for (const command of warm.commands ?? []) {
        const [member] = parseWarmMembers([{ sessionKey: command.sessionKey, agentId: command.agentId }]);
        if (!member) continue;
        // A command this Controller does not know does nothing (protocol.md, "Enumerated values").
        if (command.action !== 'release' && command.action !== UNSUPPORTED) openFailures.opened(member);
        warmKeeper.command({ id: command.id, action: command.action, member });
      }
    } },
    warmView: () => warmKeeper.view(),
    // An owner-confirmed update closes admission immediately. Shutdown and the launcher bound cleanup time; session state must not indefinitely defer it.
    maintenanceAccess: {
      tracked: (hostId: string | undefined) => trackedProcesses(hostId),
      async end(process: { providerId: string; nativeSessionId: string }, graceMs: number) {
        const directory = providers.get(process.providerId)?.directory;
        if (!directory?.endNativeProcess) throw new Error('This provider cannot end its process.');
        return directory.endNativeProcess(process.nativeSessionId, graceMs);
      },
      async release(process: { providerId: string; nativeSessionId: string }) { const binding = sessions.byNative(process.providerId, process.nativeSessionId); if (binding) await idle.releaseNow(binding.agentId); },
      beginDrain: () => admission.beginDrain(), cancelDrain: () => admission.cancelDrain(),
      warm: () => warmKeeper.view(),
      resident: residentStatus,
      async providers() { return options.registrations.map(item => ({ providerId: item.adapter.descriptor.providerId, enabled: options.providerEnabled?.(item.directory.providerId) !== false, ...(item.nativeVersion ? { version: item.nativeVersion } : {}), ...(item.nativeExecutable ? { path: item.nativeExecutable } : {}) })); },
      async incidents() { const store = observability?.store; if (!store) return []; return (await Promise.all((await store.list()).map(summary => store.read(summary.id).catch(() => undefined)))).flatMap(record => record ?? []); },
    },
    beginControllerRestart: () => admission.beginDrain(),
    cancelControllerRestart() { admission.cancelDrain(); },
    resolveSession(agentId) { idle.touch(agentId); return liveAgent(agentId); },
    sessionBinding(agentId) { const binding = sessions.byAgent(agentId); return binding ? { providerId: binding.providerId, nativeSessionId: binding.nativeSessionId } : undefined; },
    close(): Promise<void> { return closePromise ??= (async () => {
      hostSummary.stop();
      warmKeeper.close();
      residentKeeper.close();
      reconciler?.close();
      admission.close();
      await bounded(successionReady, shutdownTimeoutMs).catch(() => undefined);
      if (workerSupportTimer) clearInterval(workerSupportTimer);
      await bounded(team?.close() ?? Promise.resolve(), shutdownTimeoutMs).catch(() => undefined);
      transcriptWatcher?.stop();
      await bounded(journals.drain(1000), shutdownTimeoutMs).catch(() => undefined);
      journals.close();
      await bounded(outbox?.close() ?? Promise.resolve(), shutdownTimeoutMs).catch(() => undefined);
      try {
        await bounded(successionBoundary?.close() ?? Promise.resolve(), shutdownTimeoutMs);
      } finally {
        successionBoundary?.retireCoverageEvidence();
        sessionReplies.close();
        sessions.close();
        const releasing = idle.close();
        providers.dispose();
        const cleanup = Promise.allSettled([releasing, relay.close(), ...providers.all().map(({ directory }) => Promise.resolve(directory.close())), ...pending]);
        try { await bounded(cleanup, shutdownTimeoutMs); }
        finally {
          // Whatever the providers' disposal left of this run's session CLIs ends now, by group, so no child outlives the Controller.
          if (reconciler) await bounded(reconciler.endChildren(), shutdownTimeoutMs).catch(() => undefined);
        }
        resourceIdIndex?.flush();
      }
    })(); } };
}

async function receiveRelayDiagnostics(body: string | undefined, sink: AgentHostOptions['onRelayDiagnostics']): Promise<AgentRemoteHttpResult> {
  if (!sink) return { status: 404, body: '' };
  let entries: RelayDiagnostic[] | undefined;
  try { entries = parseRelayDiagnosticBatch(JSON.parse(body ?? 'null')); } catch { /* Invalid JSON is rejected below. */ }
  if (!entries) return { status: 400, body: '{"error":"Invalid relay diagnostic batch."}' };
  try { await sink(entries); return { status: 204, body: '' }; }
  catch { return { status: 503, body: '{"error":"Relay diagnostics could not be appended."}' }; }
}
