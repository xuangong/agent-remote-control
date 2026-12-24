import { isSessionListingStatus, type SessionListingStatus } from '@orchardworks/agent-remote-protocol';
import { keyedError, withMessageKey, type MessageKey } from '@orchardworks/agent-client';
import { isHostProviderCandidates, isHostProviderRejection, isHostProviderSettings, type HostProviderCandidates, type HostProviderChange, type HostProviderExecutableChange, type HostProviderSettings } from '@orchardworks/agent-remote-protocol';
import { providerReasonWords } from './provider-reasons.js';
import { isHostStatus, type HostStatus } from '@orchardworks/agent-remote-protocol';
import { isDiagnosticsBundle, isEndProcessResult, isEndProgramResult, isHostActionHistory, isMachineStatus, isRestartAccepted, type DiagnosticsBundle, type EndProcessRequest, type EndProcessResult, type EndProgramResult, type HostActionHistory, type MachineStatus, type RestartAccepted } from '@orchardworks/agent-remote-protocol';
import { SESSION_REQUEST_ID_HEADER, isRelayRequestLeg, isSessionIncident, isSessionIncidentList, isSessionIncidentStats, type RelayRequestLeg, type SessionIncident, type SessionIncidentList, type SessionIncidentReport, type SessionIncidentStats, type SessionIncidentSummary } from '@orchardworks/agent-remote-protocol';
import { isSuccessionDescription, isSuccessionActionResult, type SuccessionDescription, type SuccessionActionResult, type NativePrefixSelection } from '@orchardworks/agent-remote-protocol';
export type { SuccessionDescription, SuccessionActionResult } from '@orchardworks/agent-remote-protocol';
import type {NativeSessionOwner} from '@orchardworks/agent-remote-protocol';
import { trustedAction } from './trusted-device.js';
import { workspaceFetch } from './workspace-access.js';
import { isCodexDaemonStatus, type CodexDaemonStatus, type CodexDaemonRestart } from '@orchardworks/agent-remote-protocol';
import type { DeviceUpdate, ControllerReleaseDiscovery, ControllerUpdateStatus } from '@orchardworks/agent-remote-protocol';
import type { HostNoteDetail, HostPairingService, PairingInvitation, RemoteHost, HostStopResult, PairingPurpose, PairingHistory } from './remote-host.js';
export interface SessionSummary {
  nativeSessionId: string;
  providerId: string;
  title: string;
  workspace?: string;
  model?: string;
  createdAt: string;
  updatedAt: string;
  state: 'idle' | 'running' | 'waiting' | 'unknown' | 'unavailable';
}
export interface SessionCatalogPage { items: SessionSummary[]; hasMore: boolean; nextCursor?: string; revision: string }
export interface SessionWorkspace { id: string; name: string; path: string }
export interface WorkspaceFolderPage { path: string; parentPath: string | null; roots: string[]; folders: Array<{ name: string; path: string }>; nextOffset: number | null }
export interface CreateSessionOptions { creationSource?: import('@orchardworks/agent-remote-protocol').CreationSource; conversationKind?: 'side' | 'ask'; editNativeSessionId?: string; editTurnId?: string; editMessageId?: string; sourceNativeSessionId?: string; workspaceId?: string; cwd?: string; model?: string; reasoningEffort?: string; planning?: boolean }
export interface OpenedSession { hostId?: string; agentId: string; providerId: string; nativeSessionId: string; title: string; parentAgentId?: string; parentNativeSessionId?: string; createdAt?: string }
export class DirectoryError extends Error {
  /** The Host the failed request was sent to, when it was a Host's. */
  hostId?: string;
  /** The provider the failed request named, when it named one. */
  providerId?: string;
  constructor(message: string, readonly code?: string, readonly status?: number, readonly requestId?: string, readonly nativeOwner?: NativeSessionOwner) { super(message); }
}
/** A failure response: the words the Relay sent when it sent any (data stays as sent), else the fallback in the reader's language. */
function failedResponse(sent: unknown, fallback: string, key: MessageKey, code?: string, status?: number, requestId?: string, nativeOwner?: NativeSessionOwner): DirectoryError {
  const error = new DirectoryError(sent as string ?? fallback, code, status, requestId, nativeOwner);
  const own = code ? CODE_WORDS[code] : undefined;
  return own ? withMessageKey(error, own) : sent === undefined || sent === null ? withMessageKey(error, key) : error;
}
/** Open failures the page words itself, in the reader's language, whatever the Relay sent. */
const CODE_WORDS: Readonly<Record<string, MessageKey>> = { workspace_missing: 'sessions.conversation.workspaceMissing', session_history_unavailable: 'sessions.conversation.historyUnavailable' };
/** The Relay keeps no history of an ended session that was asked for read-only, so it cannot be opened. */
export const sessionHistoryUnavailable = (error: unknown): boolean => error instanceof DirectoryError && error.code === 'session_history_unavailable';
/** The Host's native agent looked the session up by its identity and has no such session, so opening it again cannot succeed. */
export const nativeSessionMissing = (error: unknown): boolean => error instanceof DirectoryError && error.code === 'native_session_unavailable';
export interface SuccessionPrepareInput { operationId: string; providerId: string; nativeSessionId: string; expectedRevision: number; targetProviderId?: string; preparation?: NativePrefixSelection }
export class SessionDirectoryClient {
  readonly cachedPages = new Map<string, SessionCatalogPage>();
  constructor(private readonly baseUrl: string, private readonly fetcher: typeof fetch = workspaceFetch, private readonly hostId = 'local') {}
  /** `opening` marks a request that leads to an attach, create or takeover: it carries one request id, which the failure keeps for the page to show and report. */
  private async request<T>(path: string, body?: unknown, signal?: AbortSignal, opening = false): Promise<T> {
    const requestId = opening ? `req-${crypto.randomUUID()}` : undefined;
    const response = await this.fetcher(new URL(`v1/remote/${this.hostId === 'local' ? '' : `hosts/${encodeURIComponent(this.hostId)}/`}${path}`, this.baseUrl.endsWith('/') ? this.baseUrl : `${this.baseUrl}/`), body === undefined ? { signal } : {
      signal,
      method: 'POST', headers: { 'content-type': 'application/json', ...(requestId ? { [SESSION_REQUEST_ID_HEADER]: requestId } : {}) }, body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) {
      const failure = failedResponse(data.error ?? data.message, 'Session service is unavailable.', 'hosts.error.sessionService', data.code, response.status, typeof data.requestId === 'string' ? data.requestId : requestId, data.nativeOwner);
      if (this.hostId !== 'local') failure.hostId = this.hostId;
      const named = (body as { providerId?: unknown } | undefined)?.providerId;
      if (typeof named === 'string') failure.providerId = named;
      throw failure;
    }
    return data as T;
  }
  async describeSuccession(providerId: string, nativeSessionId: string, preparation?: NativePrefixSelection): Promise<SuccessionDescription> {
    const value = await this.request('succession/describe', { providerId, nativeSessionId, ...(preparation ? { preparation } : {}) }, AbortSignal.timeout(15000));
    if (!isSuccessionDescription(value)) throw keyedError('hosts.error.handoffEligibility');
    return value;
  }
  async prepareSuccession(input: SuccessionPrepareInput): Promise<SuccessionActionResult> {
    const value = await this.request('succession/prepare', input, AbortSignal.timeout(50000));
    if (!isSuccessionActionResult(value)) throw keyedError('hosts.error.handoffResult');
    return value;
  }
  async successionAction(action: 'commit' | 'cancel' | 'status' | 'reconcile', operationId: string, options?: { includeContext?: true; signal?: AbortSignal; original?: SuccessionPrepareInput }): Promise<SuccessionActionResult> {
    if (options?.original && (action !== 'cancel' || options.original.operationId !== operationId)) throw keyedError('hosts.error.handoffCancel');
    const value = await this.request(`succession/${action}`, { ...options?.original, operationId, ...(options?.includeContext ? { includeContext: true } : {}) }, options?.signal ?? AbortSignal.timeout(50000));
    if (!isSuccessionActionResult(value)) throw keyedError('hosts.error.handoffResult');
    return value;
  }
  sessionRefs(providerId: string, nativeSessionId: string): Promise<import('./session-references.js').LabSessionRefs> {
    return this.request(`session/refs?${new URLSearchParams({ providerId, nativeSessionId })}`, undefined, AbortSignal.timeout(15000));
  }
  changeSessionRef(providerId: string, nativeSessionId: string, action: 'add' | 'remove', target: { providerId: string; nativeSessionId: string }): Promise<import('./session-references.js').LabSessionRefs> {
    return this.request('session/refs', { providerId, nativeSessionId, action, target }, AbortSignal.timeout(20000));
  }
  /** The session's native title as its Host reports it (through the Host owner's session commands); undefined while it has none. */
  async nativeTitle(providerId: string, nativeSessionId: string, signal?: AbortSignal): Promise<string | undefined> {
    const value = await this.request<{ result?: { session?: { title?: unknown } } }>('session/call',
      { request: { command: 'read', target: `${this.hostId}/${providerId}/${nativeSessionId}`, limit: 0 } }, signal);
    const title = value.result?.session?.title;
    return typeof title === 'string' ? title : undefined;
  }
  rename(providerId: string, nativeSessionId: string, title: string, operationId: string): Promise<{ title: string }> {
    return this.request('session/rename', { providerId, nativeSessionId, title, operationId }, AbortSignal.timeout(35000));
  }
  list(providerId: string, cursor?: string, signal?: AbortSignal): Promise<SessionCatalogPage> {
    const query = new URLSearchParams({ providerId, limit: '30' });
    if (cursor) query.set('cursor', cursor);
    return this.request(`catalog?${query}`, undefined, signal);
  }
  async listing(providerId: string, refresh = false): Promise<SessionListingStatus> {
    const value = await this.request(`catalog/listing${refresh ? '' : '?' + new URLSearchParams({ providerId })}`,
      refresh ? { providerId } : undefined, AbortSignal.timeout(15000));
    if (!isSessionListingStatus(value)) throw withMessageKey(new DirectoryError('The session listing status is invalid.'), 'hosts.error.listingInvalid');
    return value;
  }
  revision(providerId: string): Promise<{ revision: string }> { return this.request(`catalog/revision?${new URLSearchParams({ providerId })}`); }
  workspaces(providerId: string): Promise<{ workspaces: SessionWorkspace[] }> { return this.request(`workspaces?${new URLSearchParams({ providerId })}`); }
  folders(providerId: string, options: { path?: string; offset?: number; search?: string; hidden?: boolean } = {}, signal?: AbortSignal): Promise<WorkspaceFolderPage> {
    const query = new URLSearchParams({ providerId });
    if (options.path) query.set('path', options.path);
    if (options.offset) query.set('offset', String(options.offset));
    if (options.search) query.set('search', options.search);
    if (options.hidden) query.set('hidden', '1');
    return this.request(`workspace-folders?${query}`, undefined, signal);
  }
  attach(providerId: string, nativeSessionId: string, signal?: AbortSignal, takeOver?: string): Promise<{ agentId: string; nativeSessionId?: string }> { return this.request('attach', { providerId, nativeSessionId, ...(takeOver ? {takeOver} : {}) }, signal, true); }
  /** An ended session, read from the Relay's journal only: the Relay never asks its Controller to resume it. */
  attachEnded(providerId: string, nativeSessionId: string, signal?: AbortSignal): Promise<{ agentId: string; nativeSessionId?: string }> { return this.request('attach', { providerId, nativeSessionId, readOnly: true }, signal, true); }
  attachHistorical(providerId: string, nativeSessionId: string, roleId: string, signal?: AbortSignal): Promise<{ agentId: string; nativeSessionId: string }> { return this.request('history/attach', { providerId, nativeSessionId, roleId }, signal, true); }
  createFolder(providerId: string, parentPath: string, name: string, signal?: AbortSignal): Promise<{ path: string }> {
    return this.request('workspace-folders/create', { providerId, parentPath, name }, signal);
  }
  attachChild(providerId: string, parentNativeSessionId: string, nativeSessionId: string, signal?: AbortSignal): Promise<{ agentId: string; nativeSessionId: string }> { return this.request('child/attach', { providerId, parentNativeSessionId, nativeSessionId }, signal, true); }
  create(providerId: string, operationId: string, options: CreateSessionOptions): Promise<{ agentId: string; nativeSessionId?: string }> { const { conversationKind, ...native } = options; return this.request('create', { providerId, operationId, ...native, ...(this.hostId !== 'local' && conversationKind ? { conversationKind } : {}) }, undefined, true); }
}

export class RemoteHostClient implements HostPairingService {
  get serverUrl(): string { return new URL(this.baseUrl).origin; }
  invitation?: PairingInvitation;
  constructor(private readonly baseUrl: string) {}
  private async request<T>(path: string, method = 'GET', requestBody?: unknown, timeoutMs?: number): Promise<T> {
    const executable = /^hosts\/([^/]+)\/provider-executable$/.exec(path);
    const trusted = method === 'POST' && executable ? await trustedAction(this.baseUrl, decodeURIComponent(executable[1]!), requestBody as HostProviderExecutableChange) : undefined;
    const response = trusted ?? await workspaceFetch(new URL(`v1/remote/${path}`, this.baseUrl.endsWith('/') ? this.baseUrl : `${this.baseUrl}/`), { method, ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
      ...(method === 'POST' || method === 'PUT' ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(requestBody ?? {}) } : {}) });
    const body = await response.json();
    const refusal = !response.ok && isHostProviderRejection(body) ? providerReasonWords(body.code, body.data) : undefined;
    if (!response.ok) throw body.code === 'reauthentication_required'
      ? withMessageKey(new DirectoryError('A recent sign-in is required.', body.code, response.status, typeof body.requestId === 'string' ? body.requestId : undefined), 'hosts.error.recentSignIn')
      : refusal ? withMessageKey(new DirectoryError(body.error, body.code, response.status), refusal.key, refusal.params)
      : failedResponse(body.error, 'Remote Host service is unavailable.', 'hosts.error.hostService', body.code, response.status, typeof body.requestId === 'string' ? body.requestId : undefined);
    return body as T;
  }
  async hosts(): Promise<{ hosts: RemoteHost[] }> {
    return this.request<{ hosts: RemoteHost[] }>('hosts');
  }
  controllerRelease(options: { refresh?: boolean } = {}): Promise<ControllerReleaseDiscovery> { return this.request(`controller-release${options.refresh ? '?refresh=1' : ''}`, 'GET', undefined, 35000); }
  async providerSettings(hostId: string, input?: HostProviderChange): Promise<HostProviderSettings> {
    const value = await this.request(`hosts/${encodeURIComponent(hostId)}/provider-settings`, input ? 'POST' : 'GET', input, 50000);
    if (!isHostProviderSettings(value)) throw keyedError('hosts.error.providerResult');
    return value;
  }
  /** The programs this Host can find for one coding agent, each with its version or why it cannot be used. */
  async providerCandidates(hostId: string, providerId: string): Promise<HostProviderCandidates> {
    const value = await this.request(`hosts/${encodeURIComponent(hostId)}/provider-executable?providerId=${encodeURIComponent(providerId)}`, 'GET', undefined, 50000);
    if (!isHostProviderCandidates(value)) throw keyedError('hosts.error.providerResult');
    return value;
  }
  /** Chooses the program a coding agent runs, or `null` for automatic; a refusal is thrown with the reason the page can translate. */
  async providerExecutable(hostId: string, input: HostProviderExecutableChange): Promise<HostProviderSettings> {
    const value = await this.request(`hosts/${encodeURIComponent(hostId)}/provider-executable`, 'POST', input, 50000);
    if (!isHostProviderSettings(value)) throw keyedError('hosts.error.providerResult');
    return value;
  }
  async codexDaemon(hostId: string, input?: CodexDaemonRestart): Promise<CodexDaemonStatus> {
    const value = await this.request(`hosts/${encodeURIComponent(hostId)}/codex-daemon`, input ? 'POST' : 'GET', input, 15000);
    if (!isCodexDaemonStatus(value)) throw keyedError('hosts.error.daemonResult');
    return value;
  }
  async hostStatus(hostId: string): Promise<HostStatus> {
    const value = await this.request(`hosts/${encodeURIComponent(hostId)}/status`, 'GET', undefined, 15000);
    if (!isHostStatus(value)) throw keyedError('hosts.error.statusUnverified');
    return value;
  }
  /** The machine now: load, memory, disks and the processes the Controller started. \`record\` writes the read to the Host's action history; the Relay answers 501 for an older Controller. */
  async machineStatus(hostId: string, options: { record?: boolean; watch?: boolean } = {}): Promise<MachineStatus> {
    const flags = [options.record ? 'record=1' : '', options.watch ? 'watch=1' : ''].filter(Boolean);
    const value = await this.request(`hosts/${encodeURIComponent(hostId)}/maintenance/status${flags.length ? `?${flags.join('&')}` : ''}`, 'GET', undefined, 20000);
    if (!isMachineStatus(value)) throw keyedError('hosts.error.maintenanceInvalid');
    return value;
  }
  async restartController(hostId: string, operationId: string): Promise<RestartAccepted> {
    const value = await this.request(`hosts/${encodeURIComponent(hostId)}/maintenance/restart`, 'POST', { operationId }, 20000);
    if (!isRestartAccepted(value)) throw keyedError('hosts.error.maintenanceInvalid');
    return value;
  }
  async endProcess(hostId: string, target: EndProcessRequest): Promise<EndProcessResult> {
    const value = await this.request(`hosts/${encodeURIComponent(hostId)}/maintenance/end-process`, 'POST', target, 30000);
    if (!isEndProcessResult(value)) throw keyedError('hosts.error.maintenanceInvalid');
    return value;
  }
  async endProgram(hostId: string, group: string): Promise<EndProgramResult> {
    const value = await this.request(`hosts/${encodeURIComponent(hostId)}/maintenance/end-program`, 'POST', { group }, 30000);
    if (!isEndProgramResult(value)) throw keyedError('hosts.error.maintenanceInvalid');
    return value;
  }
  async diagnosticsBundle(hostId: string): Promise<DiagnosticsBundle> {
    const value = await this.request(`hosts/${encodeURIComponent(hostId)}/maintenance/diagnostics`, 'POST', {}, 60000);
    if (!isDiagnosticsBundle(value)) throw keyedError('hosts.error.maintenanceInvalid');
    return value;
  }
  async actionHistory(hostId: string): Promise<HostActionHistory> {
    const value = await this.request(`hosts/${encodeURIComponent(hostId)}/maintenance/history`, 'GET', undefined, 15000);
    if (!isHostActionHistory(value)) throw keyedError('hosts.error.maintenanceInvalid');
    return value;
  }
  /** The Host's recent session problems, newest first. The Relay answers 501 for a Controller that records none. */
  async incidents(hostId: string): Promise<SessionIncidentList> {
    const value = await this.request(`hosts/${encodeURIComponent(hostId)}/incidents`, 'GET', undefined, 15000);
    if (!isSessionIncidentList(value)) throw keyedError('hosts.error.incidentsInvalid');
    return value;
  }
  async incident(hostId: string, id: string): Promise<SessionIncident> {
    const value = await this.request(`hosts/${encodeURIComponent(hostId)}/incidents/${encodeURIComponent(id)}`, 'GET', undefined, 15000);
    if (!isSessionIncident(value)) throw keyedError('hosts.error.incidentsInvalid');
    return value;
  }
  async incidentStats(hostId: string): Promise<SessionIncidentStats> {
    const value = await this.request(`hosts/${encodeURIComponent(hostId)}/incidents/stats`, 'GET', undefined, 15000);
    if (!isSessionIncidentStats(value)) throw keyedError('hosts.error.incidentsInvalid');
    return value;
  }
  /** Sends a manual report of one request: its id and nothing typed by the person. */
  async reportIncident(hostId: string, report: SessionIncidentReport): Promise<SessionIncidentSummary> {
    const value = await this.request(`hosts/${encodeURIComponent(hostId)}/incidents`, 'POST', report, 20000);
    if (!isSessionIncidentList({ incidents: [value] })) throw keyedError('hosts.error.incidentsInvalid');
    return value as SessionIncidentSummary;
  }
  /** The Relay's own leg of one request; undefined when the Relay no longer keeps it. */
  async requestLeg(hostId: string, requestId: string): Promise<RelayRequestLeg | undefined> {
    let value: unknown;
    try { value = await this.request(`hosts/${encodeURIComponent(hostId)}/request-legs/${encodeURIComponent(requestId)}`, 'GET', undefined, 15000); }
    catch (error) { if (error instanceof DirectoryError && error.status === 404) return undefined; throw error; }
    if (!isRelayRequestLeg(value)) throw keyedError('hosts.error.incidentsInvalid');
    return value;
  }
  async trustedControllerUpdate(hostId: string, action: DeviceUpdate): Promise<ControllerUpdateStatus | undefined> {
    const response = await trustedAction(this.baseUrl, hostId, action);
    if (!response) return;
    if (response.status !== 202) throw keyedError('settings.security.devicesFailed');
    return response.json();
  }
  controllerUpdate(hostId: string, input?: { version: string; operationId: string }): Promise<ControllerUpdateStatus> {
    return this.request(`hosts/${encodeURIComponent(hostId)}/controller-update`, input ? 'POST' : 'GET', input, 20000);
  }
  pair(purpose: PairingPurpose = 'host-only'): Promise<PairingInvitation> { return this.request('pairings', 'POST', { purpose }); }
  pairings(): Promise<PairingHistory> { return this.request('pairings'); }
  async revokePairing(id: string): Promise<void> { await this.request(`pairings/${encodeURIComponent(id)}/revoke`, 'POST'); }
  async deletePairing(id: string): Promise<void> { await this.request(`pairings/${encodeURIComponent(id)}`, 'DELETE'); }
  async rotate(hostId: string): Promise<{ ok: true; status: 'pending' | 'rotated' }> {
    const value = await this.request<{ ok?: boolean; status?: string }>(`hosts/${encodeURIComponent(hostId)}/rotate`, 'POST');
    if (value.ok !== true || !['pending', 'rotated'].includes(value.status ?? '')) throw keyedError('hosts.error.rotationResult');
    return value as { ok: true; status: 'pending' | 'rotated' };
  }
  /** Names a Host as its owner calls it, or with null goes back to the name its computer reports. */
  async setHostName(hostId: string, name: string | null): Promise<{ name: string; machineName?: string; nameSet: boolean }> {
    const value = await this.request<{ name?: unknown; machineName?: unknown; nameSet?: unknown }>(`hosts/${encodeURIComponent(hostId)}/name`, 'PUT', { name });
    if (typeof value.name !== 'string' || typeof value.nameSet !== 'boolean') throw keyedError('hosts.error.hostName');
    return { name: value.name, ...(typeof value.machineName === 'string' ? { machineName: value.machineName } : {}), nameSet: value.nameSet };
  }
  /** A Host's environment note; the history comes only to the owner. */
  async hostNote(hostId: string): Promise<HostNoteDetail> { return noteDetail(await this.request<unknown>(`hosts/${encodeURIComponent(hostId)}/note`)); }
  async setHostNote(hostId: string, text: string, why?: string): Promise<HostNoteDetail> {
    return noteDetail(await this.request<unknown>(`hosts/${encodeURIComponent(hostId)}/note`, 'PUT', { text, ...(why ? { why } : {}) }));
  }
  async restoreHostNote(hostId: string, version: number): Promise<HostNoteDetail> {
    return noteDetail(await this.request<unknown>(`hosts/${encodeURIComponent(hostId)}/note/restore`, 'POST', { version }));
  }
  async stop(hostId: string, operationId = crypto.randomUUID()): Promise<{ results: HostStopResult[] }> {
    const value = await this.request<{ results?: HostStopResult[] }>(`hosts/${encodeURIComponent(hostId)}/stop`, 'POST', { operationId });
    if (!Array.isArray(value.results) || !value.results.every(result => result && typeof result.agentId === 'string' && ['cancelled', 'unsupported', 'failed'].includes(result.status) && (result.message === undefined || typeof result.message === 'string'))) throw keyedError('hosts.error.stopResults');
    return { results: value.results };
  }
  async revoke(hostId: string): Promise<void> { await this.request(`hosts/${encodeURIComponent(hostId)}/revoke`, 'POST'); }
  /** The providers of a Host whose sessions the Relay reads ahead of an open conversation (the owner's choice). */
  async smartReading(hostId: string): Promise<{ providers: string[] }> {
    const value = await this.request<{ providers?: unknown }>(`hosts/${encodeURIComponent(hostId)}/smart-reading`);
    if (!Array.isArray(value.providers) || !value.providers.every(item => typeof item === 'string')) throw keyedError('hosts.error.smartReading');
    return { providers: value.providers };
  }
  /** How many sessions a Host's Controller keeps ready ahead of the person (the owner's choice; 0 is off), with the default and the most. */
  async warmLimit(hostId: string): Promise<{ limit: number; default: number; max: number; residentCap?: number | null }> {
    const value = await this.request<{ limit?: unknown; default?: unknown; max?: unknown; residentCap?: unknown }>(`hosts/${encodeURIComponent(hostId)}/warm`);
    if (!Number.isInteger(value.limit) || !Number.isInteger(value.default) || !Number.isInteger(value.max)) throw keyedError('hosts.error.warmSessions');
    if (value.residentCap !== undefined && value.residentCap !== null && !Number.isInteger(value.residentCap)) throw keyedError('hosts.error.warmSessions');
    return { limit: value.limit as number, default: value.default as number, max: value.max as number, ...(value.residentCap === undefined ? {} : { residentCap: value.residentCap as number | null }) };
  }
  /** The owner's cap of resident runtimes for a Host; null gives the Host its own figure from its memory. */
  async setResidentCap(hostId: string, residentCap: number | null): Promise<{ residentCap: number | null }> {
    const value = await this.request<{ residentCap?: unknown }>(`hosts/${encodeURIComponent(hostId)}/warm`, 'PUT', { residentCap });
    if (value.residentCap !== null && !Number.isInteger(value.residentCap)) throw keyedError('hosts.error.warmSessions');
    return { residentCap: value.residentCap as number | null };
  }
  async setWarmLimit(hostId: string, limit: number): Promise<{ limit: number }> {
    const value = await this.request<{ limit?: unknown }>(`hosts/${encodeURIComponent(hostId)}/warm`, 'PUT', { limit });
    if (!Number.isInteger(value.limit)) throw keyedError('hosts.error.warmSessions');
    return { limit: value.limit as number };
  }
  /** Turns smart reading on or off for one provider of a Host; a refusal (no journals, not the owner) is thrown with its status. */
  async setSmartReading(hostId: string, providerId: string, enabled: boolean): Promise<{ providers: string[] }> {
    const value = await this.request<{ providers?: unknown }>(`hosts/${encodeURIComponent(hostId)}/smart-reading`, 'PUT', { providerId, enabled });
    if (!Array.isArray(value.providers) || !value.providers.every(item => typeof item === 'string')) throw keyedError('hosts.error.smartReading');
    return { providers: value.providers };
  }
}

const isEditRecord = (value: unknown): value is { version: number; at: number; by: unknown; text: string } => typeof value === 'object' && value !== null && Number.isSafeInteger((value as { version?: unknown }).version)
  && typeof (value as { at?: unknown }).at === 'number' && typeof (value as { text?: unknown }).text === 'string' && typeof (value as { by?: unknown }).by === 'object' && (value as { by?: unknown }).by !== null;
/** A note answer checked before the page trusts it. */
function noteDetail(value: unknown): HostNoteDetail {
  const raw = value as { note?: unknown; canEdit?: unknown; limit?: unknown; history?: unknown } | null;
  if (!raw || typeof raw !== 'object' || (raw.note !== null && !isEditRecord(raw.note)) || typeof raw.canEdit !== 'boolean' || !Number.isSafeInteger(raw.limit)
    || (raw.history !== undefined && !(Array.isArray(raw.history) && raw.history.every(isEditRecord)))) throw keyedError('hosts.error.hostNote');
  return { note: raw.note as HostNoteDetail['note'], canEdit: raw.canEdit, limit: raw.limit as number, ...(raw.history ? { history: raw.history as HostNoteDetail['history'] & unknown[] } : {}) };
}
