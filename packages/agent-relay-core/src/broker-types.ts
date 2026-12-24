import type { AccountLibrary, BotChain, BotFact, ChainThresholds, UnattendedState } from '@orchardworks/agent-remote-protocol';
import type { WindowGroup, WindowSessionBinding, WindowBotDetails } from '@orchardworks/agent-remote-protocol';
import type { SavedTeam } from './team-delivery.js';
import type { AttachmentStore } from './attachments.js';
import type { MissionChange } from './assistants.js';
import type { HostRecoverySelection, RevokedHost } from './host-recovery.js';
import type { BrokerAssociationState } from './succession-associations.js';
import type { BoundedSuccessionAssociationFreeze, NativePrefixSuccessionAssociationFreeze } from '@orchardworks/agent-remote-protocol';
import type { SuccessionAssociationAuthority } from '@orchardworks/agent-remote-protocol';
import type { SourceRelation } from '@orchardworks/agent-remote-protocol/model';
import type { NativeRefusal, NativeSessionOwner } from '@orchardworks/agent-remote-protocol';
import type { RelayIds } from './relay-ids.js';
import type { DiagnosticJournal } from './diagnostic-journal.js';
import type { controllerReleases } from './controller-releases.js';
import type { ControllerIdentity } from '@orchardworks/agent-remote-protocol';
import type { SavedPairingKey } from './pairing-keys.js';
import type { HostEnvironment, PairingPurpose } from '@orchardworks/agent-remote-protocol';
import type { HostSessionState } from '@orchardworks/agent-remote-protocol';
import type { HostNoteRecord } from '@orchardworks/agent-remote-protocol';
import type { HostSharing, HostSharingState } from './host-sharing.js';
import type { HostPreviewState } from './host-previews.js';
import type { BrokerScheduler, RelaySocket } from './transport.js';
import type { JournalStore } from '@orchardworks/agent-remote-journal';
import type { HostJournals } from './host-journals.js';
import type { JournalConnection } from './journal-uplink.js';
import type { HostStreamEntry } from './journal-host-stream.js';

export type SharedCreation = { subject: string; operationId: string; fingerprint: string; reservation: ReturnType<HostSharing['reserve']> };
export type RpcResponse = { status: number; body: string; requestId?: string };
export type ProviderDescriptor = { providerId: string; displayName: string; promptEditing?: true; sessionRename?: true; sessionReferences?: true; referenceNotes?: true; sessionCommands?: true; daemonControl?: true; sessionAccess?: { readOnly: true }; sessionGoals?: { native: true; origins: readonly ('user' | 'automatic')[] } };
export type DeviceCredential = { recovery?: HostRecoverySelection; pairingId?: string; purpose?: PairingPurpose; claimedAt?: number; expires: number; installationId?: string; kind?: 'device'; requiresRotation?: boolean };
/** A Host's latest session states, kept in memory while it is connected. changedAt: when the state last changed. */
export type HostStates = { confirmedAt?: number; states: Map<string, HostSessionState & { changedAt: number }> };
/** What one subject may see of a Host's session states. confirmedAt: when the Host last confirmed all of them. */
export type VisibleHostStates = { hostId: string; online: boolean;
  /** How much longer the Host that just lost its connection is expected back; absent when it is online or gone. */
  reconnectingMs?: number; confirmedAt?: number; states: Array<HostSessionState & { changedAt: number }> };
export type Host = {
  sessionStates?: HostStates;
  successionEnrollmentVersion?: 1 | 2 | 3;
  providerManagement?: true;
  /** The Controller also answers the website's choice of each coding agent's executable. */
  providerExecutables?: true;
  /** The Controller answers Host status reads; it said so when it connected. */
  hostStatus?: true;
  /** The Controller answers `/remote/host-status?summary=1` with its background summary; an older one would drop the connection on that path. Never persisted. */
  hostSummary?: true;
  trustedDevice?: true; persistentTrust?: true;
  /** The Controller answers session incident reads and reports; it said so when it connected. */
  incidents?: true;
  /** The Controller answers the fixed maintenance actions (status, restart, end a process, diagnostics); it said so when it connected. */
  maintenance?: true;
  /** The Controller also ends a program group of its machine (`end-program`); it said so when it connected, together with `maintenance`. */
  endProgram?: true;
  /** The Controller delivers messages from the outbox; it said so when it last connected, and the Host keeps it while offline. */
  outbox?: 1;
  /** Providers whose sessions are read from their journals; saved with the Host. Absent: every read goes to the Controller. */
  smartReading?: string[];
  /** The name the owner gave the computer. `name` stays what the machine reports; a registration never touches this. */
  customName?: string;
  /** The owner's environment note for this computer, with its edit history; account-owned, never touched by a registration. */
  note?: HostNoteRecord;
  /** The Controller publishes session journals on this connection; set when the Relay acknowledges it, never persisted. */
  journal?: JournalConnection;
  /** The Controller takes the sessions pages show (`journal_shown`) on this journal connection; set on registration, never persisted. */
  journalShown?: true;
  /** The Controller also takes the keep-warm set with the shown sessions (`journalWarm=1`); set on registration, never persisted. */
  journalWarm?: true;
  /** The Controller also takes the owner's commands for a session's runtime on the warm message (`presenceActions=1`); set on registration, never persisted. */
  presenceActions?: true;
  /** How many sessions the owner lets this Host's Controller keep warm; absent is the default, 0 turns warming off. Saved with the Host. */
  warmLimit?: number;
  /** The Controller takes the owner's resident cap on the warm message (`residentBudget=1`); set on registration, never persisted. */
  residentBudget?: true;
  /** How many session runtimes the owner lets this Host keep resident; absent, the Controller derives it from its memory. Saved with the Host. */
  residentCap?: number;
  /** The Controller offered session control and the Relay acknowledged it: the Relay owns the leases of this Host's streams. Set on registration, never persisted. */
  control?: true;
  /** The Controller answers a session's file reads before the session's stream is open, beside its runtime's resume (`earlyFileReads=1`). Set on registration, never persisted. */
  earlyFileReads?: true;
  teamManagement?: true;
  /** Team recipients follow a generic succession of their session on this Host, including to another provider. */
  teamSuccession?: 1;
  /** The Host runs bots: temporary bots as tasks, inboxes, links and rooms of main sessions. */
  tasks?: 1;
  /** Providers the Host named, with its tasks request, as taking the task tools: their assistants can be coordinators. */
  coordinatorProviders?: string[];
  connectionId?: string; stopDiagnostics?(): void;
  pairingPurpose?: PairingPurpose;
  environment?: HostEnvironment;
  controller?: ControllerIdentity;
  tunnelToken?: string;
  /** When the Controller's connection last ended; cleared when it registers again. */
  offlineAt?: number;
  /** The end of the grace in which the Host that just lost its connection counts as reconnecting; see `isReconnecting`. */
  reconnectUntil?: number;
  /** When the Controller said it was uninstalled; saved with the Host, and cleared when a Controller registers as this Host again. */
  uninstalledAt?: number;
  ready?: boolean; credentialRotation?: boolean; gatewayKeyRequested?: boolean; issueCredential?(): Promise<void>;
  id: string; installationId: string; name: string; providers: ProviderDescriptor[]; legacyDsh: boolean; generation: number; socket?: RelaySocket;
  pending: Map<string, { resolve(value: RpcResponse): void; reject(error: Error): void; timer: unknown; method: 'GET' | 'POST'; path: string; diagnostic: boolean; startedAt: number }>;
  streams: Map<string, HostStreamEntry>;
};
export type Binding = { hostId: string; providerId: string; nativeSessionId: string; agentId: string; generation: number;
  creatorSubject?: string; parentNativeSessionId?: string; sourceRelation?: SourceRelation; recovery?: Promise<void> };
export class BrokerError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly creationRejected = false, readonly requestId?: string, readonly nativeOwner?: NativeSessionOwner,
    /** The CLI refused the Controller as a client of the session, for this reason (O48). */
    readonly nativeRefusal?: NativeRefusal,
    /** When the usage limit that refused the session resets, in milliseconds since the epoch (gap 3). */
    readonly resetsAt?: number) { super(message); }
}
export interface RemoteHostBrokerState {
  teamHolds?: import('./team-maintenance.js').TeamHold[];
  teams?: SavedTeam[];
  /** The account's chains (bots design 7). */
  chains?: BotChain[];
  /** Last committed terminal per Host and native session. Private to the Relay. */
  chainReceipts?: Record<string, { sequence: number; id: string; chain: string }>;
  /** The person's thresholds for chains. */
  chainThresholds?: ChainThresholds;
  /** The account's unattended work: settings, usage and provider limits (routines design 11). */
  unattended?: UnattendedState;
  /** The account's facts about the person and its skill library. */
  library?: AccountLibrary;
  revokedHosts?: RevokedHost[];
  /** Hosts that were revoked and whose journals are not yet confirmed deleted. */
  journalDeletions?: string[];
  associations?: BrokerAssociationState;
  pairings?: SavedPairingKey[];
  previews?: HostPreviewState[];
  sharing?: HostSharingState;
  keys: Array<[string, DeviceCredential]>;
  hosts: Array<Pick<Host, 'id' | 'installationId' | 'name' | 'providers' | 'legacyDsh' | 'credentialRotation' | 'gatewayKeyRequested' | 'environment' | 'pairingPurpose' | 'controller' | 'providerManagement' | 'providerExecutables' | 'teamManagement' | 'outbox' | 'smartReading' | 'warmLimit' | 'residentCap' | 'customName' | 'note' | 'uninstalledAt'>>;
  bindings: Array<Omit<Binding, 'generation' | 'recovery'>>;
  creations: Array<[string, { fingerprint: string; agentId: string }]>;
}
export interface HostBrokerOptions {
  /** Independent Ed25519 recovery authority (base64 SPKI), disabled by default. */
  updateRecoveryKey?: string;
  /** A temporary installation guard while a reviewed Team hold is being rolled out. */
  teamRegistration?: (hostId: string, installationId: string) => 'selected' | 'conflict' | undefined;
  /** Hosted authentication capability; never enables standalone Gateway access. */
  gatewaySetup?: boolean;
  /** Where the files bots attach to messages are kept. */
  attachments?: AttachmentStore;
  /** The account's Window groups, whose bots are the assistants that message one another. */
  assistantGroups?: () => readonly WindowGroup[];
  /** How long the Controller may take to start a session's runtime before the page is told it is preparing; tests shorten it. */
  preparingAfterMs?: number;
  /** Places a bot another bot created in a group of the account: its view of the session and its details (bots design 2.2). */
  placeBot?: (groupId: string, view: { id: string; binding: WindowSessionBinding }, details: WindowBotDetails) => Promise<void>;
  /** A chain passed one of the person's thresholds: a needs-you reminder for the chain's first bot, once per identity (bots design 7). */
  alertChain?: (session: { hostId: string; providerId: string; nativeSessionId: string }, identity: string) => void;
  /** Records a standing bot's own lasting change to its mission (bots design 2.3). */
  setMission?: (groupId: string, viewId: string, change: MissionChange) => Promise<void>;
  /** Records a standing bot's memory as it stands (bots step 8c). */
  setMemory?: (groupId: string, viewId: string, memory: BotFact[]) => Promise<void>;
  /** Binds a bot's view to another session: its main session after a move to another Host (`bot-migration.md`). */
  rebindBot?: (botId: string, binding: WindowSessionBinding) => Promise<void>;
  /** Moves a standing bot to another chief, a bot's id, or to the person (null). */
  setChief?: (botId: string, chief: string | null) => Promise<void>;
  setPrimary?: (botId: string, primary: boolean) => Promise<void>;
  /** Messages waiting for this account's Hosts; Controllers that ask for it poll, claim and settle them over the uplink. */
  outbox?: { hostCall(hostId: string, call: unknown): Promise<unknown> };
  /** Where Host session journals are kept. Without it no Controller is granted journals. */
  journals?: JournalStore;
  /** How long a Controller has to answer a journal request. Defaults to 15 seconds. */
  journalRequestTimeoutMs?: number;
  /** How long a Host that returns with the id of a revoked Host waits for its journals' deletion before it is registered without journals. Default 5000. */
  journalDeletionWaitMs?: number;
  /** How long one journal deletion call may take before the pass gives up on it and the id stays pending. */
  journalDeletionTimeoutMs?: number;
  /** A journal service built elsewhere, such as one shared by every account or one that reaches journal partitions; used instead of `journals`. */
  journalService?: HostJournals;
  /** Internal opt-in; only a Gateway-authenticated tenant can supply this authority. */
  successionEnrollment?: SuccessionAssociationAuthority;
  /** Pure synchronous selection from the complete post-increment Broker draft; no native effects. */
  successionProjectionAllowance?: (context: { hostId: string; broker: Readonly<RemoteHostBrokerState>; freeze: Omit<BoundedSuccessionAssociationFreeze | NativePrefixSuccessionAssociationFreeze, 'maxProjectionBytes'> }) => number;
  diagnostics?: DiagnosticJournal;
  ownerSubject?: string;
  userStreamCount?(subject: string): number;
  /** The most browser streams one Host serves; the default is `HOST_STREAM_LIMIT`. */
  hostStreamLimit?: number;
  controllerReleases?: Pick<typeof controllerReleases, 'latest'> & Partial<Pick<typeof controllerReleases, 'version'>>;
  origin: string;
  rpcTimeoutMs?: number;
  /** Keep the original native creation result receivable after an HTTP caller stops waiting. */
  creationTimeoutMs?: number;
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  /** How many consecutive heartbeats a Host may leave unanswered before the connection closes; the default is 1, so two silent beats end it. */
  heartbeatMissedBeats?: number;
  /** How long a Host that lost its connection stays `reconnecting` before it is offline. Defaults to 30 seconds. */
  reconnectGraceMs?: number;
  /** How long a request waits for a reconnecting Host to register before it answers 503 `host_reconnecting`. Defaults to 5 seconds. */
  reconnectWaitMs?: number;
  /** How long a connected Host may take to send its registration, in milliseconds. Defaults to 20 seconds. */
  registrationDeadlineMs?: number;
  keyLifetimeMs?: number;
  publicUrl?: string;
  onPairing?(key: string, expiresAt: number): void;
  /** Account security and credential management, independent of storage durability. */
  accountBacked?: boolean;
  /** Legacy account-mode option. Prefer accountBacked in hosted compositions. */
  durable?: boolean;
  initialState?: RemoteHostBrokerState;
  onStateChange?(state: RemoteHostBrokerState): void | Promise<void>;
  /**
   * Bytes the Relay's state may still grow, and may grow before support groups are removed to make room; negative when it is
   * over. A Team change may not grow the account's Teams by more than growth. Absent, only each Team's own bound applies.
   */
  stateRoom?(): { growth: number; retention: number };
  /** A Host's session states or connection changed. */
  onSessionStates?(): void;
  now?(): number;
  scheduler?: BrokerScheduler;
  /** Where ids and secrets come from; defaults to the system's secure source. */
  ids?: RelayIds;
}

