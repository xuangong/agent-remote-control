// What the Workbench knows of a Host and how it pairs one: the types every feature reads, served by the Relay's Host routes.
import type { DeviceUpdate, CurrentHostNote, HostNoteEdit } from '@orchardworks/agent-remote-protocol';
import type { DiagnosticsBundle, EndProcessRequest, EndProcessResult, EndProgramResult, HostActionHistory, MachineStatus, RestartAccepted, HostProviderCandidates, HostProviderChange, HostProviderExecutableChange, HostProviderSettings, CodexDaemonRestart, CodexDaemonStatus, ControllerIdentity, ControllerReleaseDiscovery, ControllerUpdateStatus, HostEnvironment, HostStatus, PairingPurpose, RelayRequestLeg, SessionIncident, SessionIncidentList, SessionIncidentReport, SessionIncidentStats, SessionIncidentSummary } from '@orchardworks/agent-remote-protocol';

/** coordinator: the Host runs tasks and gives this provider's sessions the task tools, so its assistants can be coordinators. */
export interface HostProvider { providerId: string; displayName: string; coordinator?: true; daemonControl?: true; sessionRename?: true; sessionReferences?: true; referenceNotes?: true; sessionCommands?: true }
export interface RemoteHost {
  id: string; name: string;
  /** `name` is what the owner named the computer when `nameSet`, and then `machineName` is what the machine reports. */
  machineName?: string; nameSet?: true;
  online: boolean;
  /** The Relay lost this Host's connection a moment ago and expects it back within seconds; `online` is false. Read through `hostCondition`. */
  reconnecting?: true;
  managed?: boolean; providers?: HostProvider[]; providerId?: string;
  controller?: ControllerIdentity;
  providerManagement?: true;
  /** The Controller lists and validates the executable of a coding agent and saves the owner's choice. */
  providerExecutables?: true;
  teamManagement?: true;
  /** The Controller answers Host status reads: open sessions, CPU, memory and disks. */
  hostStatus?: true;
  /** The Controller records session incidents and answers the owner's reads of them; a Host without it is an older Controller. */
  incidents?: true;
  /** The Controller answers the fixed maintenance actions; a Host without it is an older Controller: "Update this computer to use this". */
  maintenance?: true;
  /** The Controller also ends a program of the machine (`end-program`); without it the page says to update. */
  endProgram?: true;
  /** The Relay owns this Host's session control; without it the Controller cannot open sessions until it is updated. */
  sessionControl?: true;
  /** The Controller delivers messages that waited for this Host while it was offline; the Relay remembers it while offline. */
  outbox?: 1;
  /** The Controller said it was uninstalled, when `uninstalledAt` says; `online` is then false. Read through `hostCondition`. */
  uninstalled?: true; uninstalledAt?: number;
  credentialRotation?: boolean; environment?: HostEnvironment;
  access?: 'owner' | 'shared'; sessionQuota?: { limit: number; used: number };
  /** The owner's environment note for this computer: the current text, who wrote it and when. */
  note?: CurrentHostNote;
}
/** A Host's note as its own route answers: `history` (newest first) only for the owner, who alone can edit. */
export interface HostNoteDetail { note: CurrentHostNote | null; canEdit: boolean; limit: number; history?: HostNoteEdit[] }
export type { PairingPurpose } from '@orchardworks/agent-remote-protocol';
export interface PairingInvitation { id?: string; key: string; expiresAt: string; serverUrl: string; command?: string; purpose?: PairingPurpose; createdAt?: string }
export interface PairingRecord { id: string; purpose: PairingPurpose; createdAt: string; expiresAt: string; status: 'unused' | 'used' | 'obsolete' | 'revoked'; usedAt?: string; revokedAt?: string; hostId?: string; hostName?: string }
export interface PairingHistory { pairings: PairingRecord[]; availablePurposes?: PairingPurpose[] }
export interface HostStopResult { agentId: string; status: 'cancelled' | 'unsupported' | 'failed'; message?: string }
export interface HostPairingService {
  readonly serverUrl?: string;
  providerSettings?(hostId: string, input?: HostProviderChange): Promise<HostProviderSettings>;
  providerCandidates?(hostId: string, providerId: string): Promise<HostProviderCandidates>;
  providerExecutable?(hostId: string, input: HostProviderExecutableChange): Promise<HostProviderSettings>;
  codexDaemon?(hostId: string, input?: CodexDaemonRestart): Promise<CodexDaemonStatus>;
  controllerRelease?(options?: { refresh?: boolean }): Promise<ControllerReleaseDiscovery>;
  trustedControllerUpdate?(hostId: string, action: DeviceUpdate): Promise<ControllerUpdateStatus | undefined>;
  controllerUpdate?(hostId: string, input?: { version: string; operationId: string }): Promise<ControllerUpdateStatus>;
  hostStatus?(hostId: string): Promise<HostStatus>;
  /** The fixed maintenance actions of a Host whose Controller declared \`maintenance\`. */
  machineStatus?(hostId: string, options?: { record?: boolean; watch?: boolean }): Promise<MachineStatus>;
  restartController?(hostId: string, operationId: string): Promise<RestartAccepted>;
  endProcess?(hostId: string, target: EndProcessRequest): Promise<EndProcessResult>;
  endProgram?(hostId: string, group: string): Promise<EndProgramResult>;
  diagnosticsBundle?(hostId: string): Promise<DiagnosticsBundle>;
  actionHistory?(hostId: string): Promise<HostActionHistory>;
  incidents?(hostId: string): Promise<SessionIncidentList>;
  incident?(hostId: string, id: string): Promise<SessionIncident>;
  incidentStats?(hostId: string): Promise<SessionIncidentStats>;
  reportIncident?(hostId: string, report: SessionIncidentReport): Promise<SessionIncidentSummary>;
  requestLeg?(hostId: string, requestId: string): Promise<RelayRequestLeg | undefined>;
  invitation?: PairingInvitation;
  hosts(): Promise<{ hosts: RemoteHost[] }>;
  pair(purpose?: PairingPurpose): Promise<PairingInvitation>;
  pairings?(): Promise<PairingHistory>;
  revokePairing?(id: string): Promise<void>;
  deletePairing?(id: string): Promise<void>;
  revoke?(hostId: string): Promise<void>;
  rotate?(hostId: string): Promise<{ ok: true; status: 'pending' | 'rotated' }>;
  stop?(hostId: string): Promise<{ results: HostStopResult[] }>;
  /** Names a Host as its owner calls it; null goes back to the name the computer reports. */
  setHostName?(hostId: string, name: string | null): Promise<{ name: string; machineName?: string; nameSet: boolean }>;
  /** The Host's environment note with, for the owner, its edit history. */
  hostNote?(hostId: string): Promise<HostNoteDetail>;
  /** Replaces the note as the person; empty text clears it. */
  setHostNote?(hostId: string, text: string, why?: string): Promise<HostNoteDetail>;
  /** Writes an earlier version of the note again as a new edit. */
  restoreHostNote?(hostId: string, version: number): Promise<HostNoteDetail>;
}
