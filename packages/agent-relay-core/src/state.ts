import { validTeamHolds } from './team-maintenance.js';
import { validWindowState, type SavedWorkspaceWindow } from './window-workspaces.js';
import { dropLegacyBotLifetime, hasLegacyBotLifetime, migrateBots, needsBotMigration, validBots, type SavedBot } from './bot-store.js';
import { HOST_NAME_LIMIT, isTeamTask, validHostNoteRecord } from '@orchardworks/agent-remote-protocol';
import { dropLegacyTeams, hasLegacyTeamResources, hasLegacyTeams, isOrdinaryTeam, withoutLegacyTeamResources } from './legacy-teams.js';
import { ACCOUNT_TEAM_LIMIT, savedTeamProblem, validSavedTeam } from './team-delivery.js';
import { quarantinedTeam, quarantineTeam } from './team-quarantine.js';
import { rehashFavoritesProgress, validFavoritesSuccession, type FavoritesSuccessionProgress } from './favorites-succession.js';
import { validBrokerAssociations, migrateBrokerAssociations, hasTpmParticipants, dropTpmParticipants } from './succession-associations.js';
import { validLegacySuccessionMirrors, validSuccessionAuthorities } from './session-successions.js';
import { validSourceRelation } from '@orchardworks/agent-remote-protocol/model';
import { MAX_SESSION_TITLES } from './session-titles.js';
import { validBrowserId } from './browser-devices.js';
import type { SavedFavoritesTree } from '@orchardworks/agent-remote-protocol/model';
import { validFavoritesState } from './favorites.js';
import { decodeSessionChannelServerMessageStrictly, decodeWorkspaceWindow, isOutboxEntry, isPushSubscriptionRequest, isSessionDraft, isSessionRead, OUTBOX_LIMIT, PROTOCOL_VERSION, PUSH_DEVICE_LIMIT, SESSION_DRAFT_LIMIT, SESSION_READ_LIMIT, type OutboxEntry, type PushSubscriptionRequest, type SessionDraft, type SessionRead, type SessionTitleUpdate } from '@orchardworks/agent-remote-protocol';
import type { SavedSessionMigration } from './session-migrations.js';
import { validPairingHistory } from './pairing-keys.js';
import { hasHostRecoveryMetadata, retainedHostIdentities, validHostRecovery, validRevokedHosts } from './host-recovery.js';
import { validSessionStar, starKey, MAX_USER_STARS, type SavedSessionStar } from './session-stars.js';
import type { SecurityEvent } from './security.js';
import { validControllerPath } from '@orchardworks/agent-remote-protocol/model';
import type { HostedGrant } from './auth.js';
import { hostedAuthStateConfig, hostedAuthNamespace, validAllowedEmail, type HostedAuthOptions } from './hosted-auth.js';
import { isDeviceGrant, type DeviceGrant } from '@orchardworks/agent-remote-protocol';
import type { RemoteHostBrokerState } from './broker.js';
import { joinBoardArchives, splitBoardArchives, type StoredBoardArchives } from './board-archive-storage.js';
import { validChains, validChainReceipts } from './broker-state.js';
import { isAccountLibrary, needsAboutVersion, isChainThresholds, isUnattendedState } from '@orchardworks/agent-remote-protocol';
import type { HostPreviewState } from './host-previews.js';
import { validPreviewNames } from './preview-names.js';
import { assertSuccessionCapacity, isSuccessionCapacityError, requireSuccessionEncodingCosts, type SuccessionEncodingCosts } from './succession-capacity.js';
import { decodeRemoteHostUplinkMessage, isControllerIdentity, isHostEnvironment, isPairingPurpose } from '@orchardworks/agent-remote-protocol';
import { freeze } from 'immer';
import { committed, detached, plain } from './drafts.js';

export interface SavedHostedSession { hash: string; grant: HostedGrant; sessionExpiresAt: number; id?: string; label?: string; createdAt?: number; lastSeenAt?: number; browserId?: string; activity?: number[]; authorityConfirmedAt?: number;
  trustedDevices?: DeviceGrant[]; trustDisabled?: true;
  /** A command line's session, approved in a browser: it acts as the user but never counts as recently signed in. */
  commandLine?: true }
export type SavedGatewaySession = SavedHostedSession;
export interface HostedRelayState {
  version: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;
  successionAccounting?: true;
  workspaceWindows?: SavedWorkspaceWindow[];
  /** Each account's bots (bots design 2.1), one record each; groups refer to them by `botId`. */
  bots?: SavedBot[];
  securityEvents?: SecurityEvent[];
  sessionStars?: SavedSessionStar[];
  favoritesTrees?: SavedFavoritesTree[];
  sessionMigrations?: SavedSessionMigration[];
  sessionTitles?: SessionTitleUpdate[];
  sessionTitleRevision?: number;
  /** Each account's read positions, one record per session, and when the account started keeping them. */
  sessionReads?: SavedSessionRead[];
  sessionReadAccounts?: SavedSessionReadAccount[];
  /** Each account's unsent drafts, one record per session; an empty text is a draft that was cleared. */
  sessionDrafts?: SavedSessionDraft[];
  /** Messages waiting for offline Hosts, one record per message. */
  outbox?: SavedOutboxEntry[];
  /**
   * Each account's push subscriptions, one per device (I5c). They stay in the Relay header rather than records of their own: an older
   * Worker keeps a header field it does not know, so a rollback keeps them and still reads the state.
   */
  pushSubscriptions?: SavedPushSubscription[];
  config: { origin: string; issuer: string; provider?: 'google'; clientId?: string };
  googleIdentities?: Array<{ subject: string; email: string }>;
  sessions: SavedHostedSession[];
  tenants: Array<{ subject: string; namespace: string; broker: RemoteHostBrokerState; deviceGrants?: Array<{ browserId: string; label?: string; grant: DeviceGrant }>; favoritesSuccession?: FavoritesSuccessionProgress }>;
  loginChallenges: Array<[string, LoginChallenge]>;
  consumedProofs: Array<[string, number]>;
}
export type SavedSessionRead = SessionRead & { subject: string };
export interface SavedSessionReadAccount { subject: string; since: number }
/** Read positions kept across every account. */
export const MAX_SESSION_READS = 16384;
export type SavedSessionDraft = SessionDraft & { subject: string };
/** Drafts kept across every account: at most 8 MB of text. */
export const MAX_SESSION_DRAFTS = 1024;
/** claimedAt: when the Host's Controller claimed the message for delivery. */
export type SavedOutboxEntry = OutboxEntry & { subject: string; claimedAt?: number };
/** Messages kept across every account: at most 8 MB of text. */
export const MAX_OUTBOX = 512;
/** A device's push subscription: the browser's subscription, its language and switch, for one account and one device (a browser). */
export type SavedPushSubscription = PushSubscriptionRequest & { subject: string; device: string; createdAt: number; updatedAt: number };
/** Push subscriptions kept across every account, about 200 kB of the header at most. */
export const MAX_PUSH_SUBSCRIPTIONS = 512;
export interface LoginChallenge { expiresAt: number; hostId?: string; returnPath?: string; google?: { nonce: string; verifier: string; browserHash: string; browserId?: string } }
/** What a store's commit wrote, for diagnostics. */
export interface RelayStateCommitStats {
  /** Records in the snapshot and their encoded bytes. */
  records: number; bytes: number;
  /** Records encoded from their payload, and records written to storage. */
  encoded: number; written: number;
}
export interface RelayStateStore {
  initial?: unknown;
  /**
   * Present when the store keeps the bots' board archives apart from the state (bot-board.md K6): `initial` is what it read of them.
   * Its commits then get the state without the archives, and the archives as their second argument.
   */
  boardArchives?: { initial?: unknown };
  /** A refused inbox transfer leaves the current state available. The storage commit has not started yet. */
  protectInboxHandoffs?(current: HostedRelayState, next: HostedRelayState): Promise<void>;
  /** Resolve only after the entire snapshot is durably and atomically committed. The state is frozen; never change it. */
  commit(state: HostedRelayState, boardArchives?: StoredBoardArchives): Promise<void | RelayStateCommitStats>;
  close?(): void | Promise<void>;
}
/** One commit of the Relay state. Durations are wall-clock milliseconds; a runtime may only advance its clock at I/O. */
export interface RelayStateCommitMetrics {
  durationMs: number;
  /** The change and its staging, and succession capacity accounting, which validates the state. */
  changeMs: number; capacityMs: number;
  /** Encoding and the durable write. */
  storeMs: number;
  store?: RelayStateCommitStats;
}
export function emptyRelayState(auth: HostedAuthOptions): HostedRelayState {
  return { version: 2, config: hostedAuthStateConfig(auth), sessions: [], tenants: [], loginChallenges: [], consumedProofs: [] };
}
function record(value: unknown): value is Record<string, any> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
const string = (value: unknown, max = 512): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;
const time = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
function unique<T>(values: T[], key: (value: T) => string) { return new Set(values.map(key)).size === values.length; }
/** The providers a Host reads from journals: a nonempty list of at most 64 distinct provider ids. */
function validSmartReading(value: unknown): value is string[] {
  return Array.isArray(value) && value.length >= 1 && value.length <= 64 && value.every(item => string(item)) && unique(value, item => item);
}
/** The most Hosts whose journal deletion may be pending at once. */
export const JOURNAL_DELETION_LIMIT = 1024;
/** Hosts whose journals still await deletion: a nonempty list of at most `JOURNAL_DELETION_LIMIT` distinct Host ids. */
function validJournalDeletions(value: unknown): value is string[] {
  return Array.isArray(value) && value.length >= 1 && value.length <= JOURNAL_DELETION_LIMIT && value.every(item => string(item)) && unique(value, item => item);
}
/** Frozen Teams that passed validation: a Team record's validity depends on itself alone, so a commit checks only the Teams it changed. */
const validTeams = new WeakSet<object>();
/**
 * A Team record this Relay accepts: a valid one, or one kept as stored though invalid (`team-quarantine.ts`). At load an invalid Team is
 * kept rather than failing the account's whole state; after load only that exact content is tolerated.
 */
function validTeamRecord(team: unknown, load: boolean): boolean {
  if (team !== null && typeof team === 'object' && validTeams.has(team)) return true;
  const valid = legacySupportTeam(team) || legacyTaskTeam(team) || isOrdinaryTeam(team) || validSavedTeam(withoutLegacyTeamResources(team))
    || quarantinedTeam(team) || load && quarantineTeam(team, savedTeamProblem(withoutLegacyTeamResources(team)));
  if (valid && team !== null && typeof team === 'object' && Object.isFrozen(team)) validTeams.add(team);
  return valid;
}
function validBroker(value: unknown, load = false): value is RemoteHostBrokerState {
  if (!record(value) || !Array.isArray(value.keys) || value.keys.length > 128 || !Array.isArray(value.hosts) || value.hosts.length > 128 ||
    !Array.isArray(value.bindings) || value.bindings.length > 4096 || !Array.isArray(value.creations) || value.creations.length > 4096) return false;
  if (value.teams !== undefined && (!Array.isArray(value.teams) || value.teams.length > ACCOUNT_TEAM_LIMIT || !value.teams.every((team: unknown) => validTeamRecord(team, load)) || !unique(value.teams, (team: {id:string}) => team.id))) return false;
  // What follows reads no Team: a commit that changed only Teams finds the rest of the broker as it passed before.
  if (passedBefore(value)) return true;
  if (!validBrokerRest(value)) return false;
  remember(value);
  return true;
}
/** The broker fields other than Teams of frozen brokers that passed, by their first array: a broker passes again when every one is the same. */
const passedRests = new WeakMap<object, Array<Record<string, unknown>>>();
function restOf(broker: Record<string, unknown>): Record<string, unknown> {
  const rest: Record<string, unknown> = {};
  for (const key of Object.keys(broker)) if (key !== 'teams') rest[key] = broker[key];
  return rest;
}
const frozenParts = (rest: Record<string, unknown>) => Object.values(rest).every(item => item === null || typeof item !== 'object' || Object.isFrozen(item));
function passedBefore(broker: Record<string, any>): boolean {
  const seen = passedRests.get(broker.bindings);
  if (!seen) return false;
  const rest = restOf(broker), keys = Object.keys(rest);
  return seen.some(other => Object.keys(other).length === keys.length && keys.every(key => Object.hasOwn(other, key) && other[key] === rest[key]));
}
function remember(broker: Record<string, any>) {
  const rest = restOf(broker);
  if (!Object.isFrozen(broker.bindings) || !frozenParts(rest)) return;
  const seen = passedRests.get(broker.bindings) ?? [];
  seen.push(rest); if (seen.length > 4) seen.shift();
  passedRests.set(broker.bindings, seen);
}
function validBrokerRest(value: unknown): boolean {
  if (!record(value) || !Array.isArray(value.keys) || !Array.isArray(value.hosts) || !Array.isArray(value.bindings) || !Array.isArray(value.creations)) return false;
  const hostIds = new Set(value.hosts.map((host: any) => host?.id)), agentIds = new Set(value.bindings.map((binding: any) => binding?.agentId));
  if (value.teamHolds !== undefined && !validTeamHolds(value.teamHolds)) return false;
  if (value.chainReceipts !== undefined && !validChainReceipts(value.chainReceipts)) return false;
  if (value.chains !== undefined && !validChains(value.chains)) return false;
  if (value.chainThresholds !== undefined && !isChainThresholds(value.chainThresholds)) return false;
  if (value.unattended !== undefined && !isUnattendedState(value.unattended)) return false;
  if (value.library !== undefined && !isAccountLibrary(value.library)) return false;
  if (value.associations !== undefined) { try { migrateBrokerAssociations(value.associations); } catch { return false; } }
  if (value.revokedHosts !== undefined && !validRevokedHosts(value.revokedHosts)) return false;
  if (value.journalDeletions !== undefined && !validJournalDeletions(value.journalDeletions)) return false;
  try { retainedHostIdentities(value as RemoteHostBrokerState); } catch { return false; }
  if (value.keys.some((item: unknown) => Array.isArray(item) && record(item[1]) && item[1].recovery !== undefined && (!validHostRecovery(item[1].recovery)
    || item[1].installationId !== item[1].recovery.installationId || item[1].requiresRotation !== true || item[1].kind !== undefined || item[1].purpose !== 'host-only'
    || !value.revokedHosts?.some((host: any) => host.hostId === item[1].recovery.hostId && host.installationId === item[1].recovery.installationId && host.revocationId === item[1].recovery.revocationId)))) return false;
  if (value.pairings !== undefined && !validPairingHistory(value.pairings)) return false;
  if (value.previews !== undefined && (!Array.isArray(value.previews) || value.previews.length > 128 || !value.previews.every((entry: unknown) => record(entry) && string(entry.hostId)
    && value.hosts.some((host: any) => host.id === entry.hostId) && Array.isArray(entry.pendingRemovals) && entry.pendingRemovals.length <= 1024 && entry.pendingRemovals.every((id: unknown) => string(id))
    && unique(entry.pendingRemovals, (id: string) => id) && validPreviewNames(entry) && decodeRemoteHostUplinkMessage(JSON.stringify({ uplinkVersion: 2, type: 'preview_snapshot', snapshot: entry.snapshot })).status === 'ok')
    || (Array.isArray(value.previews) && !unique(value.previews, (entry: HostPreviewState) => entry.hostId)))) return false;
  if (!value.keys.every((item: unknown) => Array.isArray(item) && item.length === 2 && /^[a-f0-9]{64}$/.test(item[0]) && record(item[1]) && time(item[1].expires) && (item[1].purpose === undefined || isPairingPurpose(item[1].purpose)) && (item[1].pairingId === undefined || string(item[1].pairingId, 128)) && (item[1].claimedAt === undefined || time(item[1].claimedAt)) && (item[1].installationId === undefined || string(item[1].installationId)) && (item[1].kind === undefined || item[1].kind === 'device') && (item[1].requiresRotation === undefined || typeof item[1].requiresRotation === 'boolean')) ||
    !value.hosts.every((host: unknown) => record(host) && string(host.id) && string(host.installationId) && string(host.name) && (host.pairingPurpose === undefined || isPairingPurpose(host.pairingPurpose)) && (host.environment === undefined || isHostEnvironment(host.environment)) && (host.controller === undefined || isControllerIdentity(host.controller)) && (host.outbox === undefined || host.outbox === 1) && (host.smartReading === undefined || validSmartReading(host.smartReading)) && (host.warmLimit === undefined || (Number.isInteger(host.warmLimit) && host.warmLimit >= 0 && host.warmLimit <= 64)) && (host.residentCap === undefined || (Number.isInteger(host.residentCap) && host.residentCap >= 1 && host.residentCap <= 64)) && (host.customName === undefined || string(host.customName, HOST_NAME_LIMIT)) && (host.note === undefined || validHostNoteRecord(host.note)) && (host.gatewayKeyRequested === undefined || typeof host.gatewayKeyRequested === 'boolean') && (host.uninstalledAt === undefined || (typeof host.uninstalledAt === 'number' && Number.isFinite(host.uninstalledAt) && host.uninstalledAt >= 0)) && typeof host.legacyDsh === 'boolean' && Array.isArray(host.providers) && host.providers.every((provider: unknown) => record(provider) && string(provider.providerId) && string(provider.displayName))) ||
    !value.bindings.every((binding: unknown) => record(binding) && ['hostId', 'providerId', 'nativeSessionId', 'agentId'].every(key => string(binding[key], 4096)) && hostIds.has(binding.hostId) && (binding.sourceRelation === undefined || validSourceRelation(binding.sourceRelation) && binding.sourceRelation.sourceNativeSessionId !== binding.nativeSessionId) && (binding.creatorSubject === undefined || string(binding.creatorSubject)) && (binding.parentNativeSessionId === undefined || string(binding.parentNativeSessionId, 4096))) ||
    !value.creations.every((item: unknown) => Array.isArray(item) && item.length === 2 && string(item[0], 16384) && record(item[1]) && string(item[1].fingerprint, 65536) && agentIds.has(item[1].agentId))) return false;
  if (!unique(value.keys, item => item[0]) || !unique(value.hosts, item => item.id) || !unique(value.hosts, item => item.installationId) || !unique(value.bindings, item => item.agentId) || !unique(value.bindings, item => JSON.stringify([item.hostId, item.providerId, item.nativeSessionId])) || !unique(value.creations, item => item[0])) return false;
  if (value.sharing !== undefined) {
    const sharing = value.sharing;
    if (!record(sharing) || !Array.isArray(sharing.grants) || sharing.grants.length > 4096 || !Array.isArray(sharing.reservations) || sharing.reservations.length > 10000 ||
      !sharing.grants.every((grant: unknown) => record(grant) && string(grant.hostId) && string(grant.subject, 256) && string(grant.label, 320) && Number.isSafeInteger(grant.sessionLimit) && grant.sessionLimit >= 0 && grant.sessionLimit <= 10000 && typeof grant.revoked === 'boolean') ||
      !sharing.reservations.every((entry: unknown) => record(entry) && ['key', 'hostId', 'subject', 'fingerprint', 'nativeRequestId'].every(key => string(entry[key], 65536)) && (entry.agentId === undefined || string(entry.agentId, 4096))) ||
      !unique(sharing.grants, item => JSON.stringify([item.hostId, item.subject])) || !unique(sharing.reservations, item => item.key)) return false;
  }
  return true;
}
/** Frozen parts of committed state that passed validation; equal identity is equal content because nobody can change them. */
interface ValidationMemo {
  tenants: WeakSet<object>; sessions: WeakSet<object>; challenges: WeakSet<object>; proofs: WeakSet<object>; events: WeakSet<object>;
  windows: WeakSet<object>; bots: WeakSet<object>; migrations: WeakSet<object>; stars: WeakSet<object>; titles: WeakSet<object>; reads: WeakSet<object>; drafts: WeakSet<object>; outbox: WeakSet<object>; push: WeakSet<object>; authorities: WeakSet<object>;
  progress: WeakSet<object>; favorites: WeakMap<object, WeakSet<object>>; normalized: WeakMap<object, boolean>;
  /** Whole collections that passed, with their uniqueness and per-account counts. */
  lists: Record<'sessions' | 'tenants' | 'challenges' | 'proofs' | 'events' | 'migrations' | 'stars' | 'reads' | 'drafts' | 'outbox' | 'push', WeakSet<object>>;
}
const memos = new WeakMap<HostedAuthOptions, ValidationMemo>();
function memoFor(auth: HostedAuthOptions): ValidationMemo {
  let memo = memos.get(auth);
  if (!memo) memos.set(auth, memo = { tenants: new WeakSet(), sessions: new WeakSet(), challenges: new WeakSet(), proofs: new WeakSet(), events: new WeakSet(), bots: new WeakSet(),
    windows: new WeakSet(), migrations: new WeakSet(), stars: new WeakSet(), titles: new WeakSet(), reads: new WeakSet(), drafts: new WeakSet(), outbox: new WeakSet(), push: new WeakSet(), authorities: new WeakSet(), progress: new WeakSet(),
    favorites: new WeakMap(), normalized: new WeakMap(),
    lists: { sessions: new WeakSet(), tenants: new WeakSet(), challenges: new WeakSet(), proofs: new WeakSet(), events: new WeakSet(), migrations: new WeakSet(), stars: new WeakSet(), reads: new WeakSet(), drafts: new WeakSet(), outbox: new WeakSet(), push: new WeakSet() } });
  return memo;
}
/** check(item), skipped for a frozen item that passed it before. */
function once<T>(seen: WeakSet<object> | undefined, item: T, check: (item: T) => boolean): boolean {
  if (seen && seen.has(item as object)) return true;
  if (!check(item)) return false;
  if (seen && item !== null && typeof item === 'object' && Object.isFrozen(item)) seen.add(item);
  return true;
}
function checkRelayState(value: unknown, auth: HostedAuthOptions, memo?: ValidationMemo, load = false): asserts value is HostedRelayState {
  const invalid = () => { throw new Error('Invalid or unsupported Relay state.'); };
  if (!record(value) || ![2, 3, 4, 5, 6, 7, 8, 9, 10, 11].includes(value.version) || !record(value.config) || value.config.origin !== auth.origin || value.config.issuer !== hostedAuthStateConfig(auth).issuer || value.config.provider !== hostedAuthStateConfig(auth).provider || value.config.clientId !== hostedAuthStateConfig(auth).clientId) return invalid();
  if (Object.hasOwn(value, 'successionAccounting') && (value.version !== 11 || value.successionAccounting !== true)) return invalid();
  if (Array.isArray(value.tenants) && value.tenants.some((tenant: any) => tenant?.broker?.associations?.freezes?.some((row: any) => row?.receipt?.version === 3)) && value.successionAccounting !== true) return invalid();
  if (value.version < 11 && Array.isArray(value.tenants) && value.tenants.some((tenant: any) => tenant?.broker?.associations?.version === 6)) return invalid();
  if (value.version < 9 && Array.isArray(value.tenants) && value.tenants.some((tenant: any) => tenant?.broker?.associations?.version === 5)) return invalid();
  if (value.version < 8 && Array.isArray(value.tenants) && value.tenants.some((tenant: any) => record(tenant?.broker) && hasHostRecoveryMetadata(tenant.broker as RemoteHostBrokerState))) return invalid();
  if (value.version < 6 && Array.isArray(value.tenants) && value.tenants.some((tenant: any) => tenant?.broker?.associations?.version === 4)) return invalid();
  if (value.version < 5 && Array.isArray(value.tenants) && value.tenants.some((tenant: any) => tenant?.broker?.associations?.version === 3)) return invalid();
  if (value.version < 4 && Array.isArray(value.tenants) && value.tenants.some((tenant: any) => tenant?.broker?.associations?.version === 2)) return invalid();
  if (value.version === 2 && Array.isArray(value.tenants) && value.tenants.some((tenant: any) => tenant?.broker?.associations !== undefined)) return invalid();
  if (!Array.isArray(value.sessions) || value.sessions.length > 1024 || !Array.isArray(value.tenants) || !Array.isArray(value.loginChallenges) || value.loginChallenges.length > 4096 || !Array.isArray(value.consumedProofs) || value.consumedProofs.length > 10000) return invalid();
  if (!once(memo?.lists.sessions, value.sessions, (sessions: any[]) => sessions.every(session => once(memo?.sessions, session, (session: unknown) => record(session) && /^[a-f0-9]{64}$/.test(session.hash) && time(session.sessionExpiresAt) && record(session.grant) && string(session.grant.subject) && session.grant.namespace === hostedAuthNamespace(auth, session.grant.subject) && time(session.grant.expiresAt) && (auth.provider === 'google' ? session.grant.provider === 'google' && session.grant.ticket === undefined && session.grant.nonce === undefined && session.grant.continuation === undefined && time(session.grant.authenticatedAt) && session.grant.authenticatedAt <= session.sessionExpiresAt : (session.grant.provider === undefined || session.grant.provider === 'gateway') && typeof session.grant.ticket === 'string' && string(session.grant.nonce) && string(session.grant.continuation, 6000)) && time(session.grant.sessionExpiresAt) && (session.id === undefined || string(session.id, 128)) && (session.browserId === undefined || validBrowserId(session.browserId)) && (session.activity === undefined || (Array.isArray(session.activity) && session.activity.length <= 8 && session.activity.every(time))) && (session.label === undefined || string(session.label, 128)) && (session.createdAt === undefined || time(session.createdAt)) && (session.lastSeenAt === undefined || time(session.lastSeenAt)) && (session.authorityConfirmedAt === undefined || time(session.authorityConfirmedAt)) && (session.trustDisabled === undefined || session.trustDisabled === true) && (session.trustedDevices === undefined || (!session.commandLine && validBrowserId(session.browserId) && Array.isArray(session.trustedDevices) && session.trustedDevices.length <= 64 && session.trustedDevices.every((item: unknown) => isDeviceGrant(item) && item.scope === 'provider-executable') && unique(session.trustedDevices, item => item.hostId))) && (session.commandLine === undefined || session.commandLine === true) && (session.grant.authenticatedAt === undefined || time(session.grant.authenticatedAt)))) && unique(sessions, item => item.hash)) ||
    !once(memo?.lists.tenants, value.tenants, (tenants: any[]) => tenants.every(tenant => once(memo?.tenants, tenant, (tenant: unknown) => record(tenant) && string(tenant.subject) && tenant.namespace === hostedAuthNamespace(auth, tenant.subject) &&
      (tenant.deviceGrants === undefined || (Array.isArray(tenant.deviceGrants) && tenant.deviceGrants.length <= 256 &&
        tenant.deviceGrants.every((entry: any) => record(entry) && validBrowserId(entry.browserId) && isDeviceGrant(entry.grant)
          && (entry.label === undefined || string(entry.label, 128))) && unique(tenant.deviceGrants, entry => entry.grant.id)
          && unique(tenant.deviceGrants, entry => JSON.stringify([entry.browserId, entry.grant.hostId, entry.grant.scope]))))
      && validBroker(tenant.broker, load))) && unique(tenants, item => item.namespace)) ||
    !once(memo?.lists.challenges, value.loginChallenges, (challenges: any[]) => challenges.every(item => once(memo?.challenges, item, (item: unknown) => Array.isArray(item) && item.length === 2 && /^[A-Za-z0-9_-]{43}$/.test(item[0]) && record(item[1]) && time(item[1].expiresAt) && (auth.provider === 'google' ? record(item[1].google) && /^[A-Za-z0-9_-]{43}$/.test(item[1].google.nonce) && /^[A-Za-z0-9_-]{43}$/.test(item[1].google.verifier) && /^[a-f0-9]{64}$/.test(item[1].google.browserHash) && (item[1].google.browserId === undefined || validBrowserId(item[1].google.browserId)) : item[1].google === undefined) && (item[1].returnPath === undefined || validControllerPath(item[1].returnPath)) && (item[1].hostId === undefined || /^[A-Za-z0-9_-]{1,256}$/.test(item[1].hostId)))) && unique(challenges, item => item[0])) ||
    !once(memo?.lists.proofs, value.consumedProofs, (proofs: any[]) => proofs.every(item => once(memo?.proofs, item, (item: unknown) => Array.isArray(item) && item.length === 2 && string(item[0], 128) && item[0].length >= 16 && time(item[1]))) && unique(proofs, item => item[0]))) return invalid();
  if (value.googleIdentities !== undefined && (auth.provider !== 'google' || !Array.isArray(value.googleIdentities) || value.googleIdentities.length > 1024 || !value.googleIdentities.every((identity: unknown) => record(identity) && string(identity.subject) && validAllowedEmail(identity.email)) || !unique(value.googleIdentities, identity => identity.subject))) return invalid();
  if (auth.provider === 'google' && value.sessions.some((session: SavedHostedSession) => !value.googleIdentities?.some((identity: { subject: string }) => identity.subject === session.grant.subject))) return invalid();
  if (value.securityEvents !== undefined && (!Array.isArray(value.securityEvents) || value.securityEvents.length > 4096 || !once(memo?.lists.events, value.securityEvents, (events: unknown[]) => events.every((event: unknown) => once(memo?.events, event, (event: unknown) => record(event) && string(event.id) && string(event.subject) && time(event.at) && string(event.action, 128) && ['allowed', 'denied'].includes(event.outcome) && (event.hostId === undefined || string(event.hostId))))))) return invalid();
  if (value.workspaceWindows !== undefined && !once(memo?.windows, value.workspaceWindows, validWindowState)) return invalid();
  if (value.bots !== undefined && !once(memo?.bots, value.bots, validBots)) return invalid();
  if (!value.tenants.every((tenant: HostedRelayState['tenants'][number]) => once(memo?.authorities, tenant, tenant => validSuccessionAuthorities({ config: value.config, tenants: [tenant] } as HostedRelayState)))) return invalid();
  if (Object.hasOwn(value, 'sessionSuccessions') && (value.version >= 6 || !validLegacySuccessionMirrors(value.sessionSuccessions, value as HostedRelayState))) throw new Error('Invalid legacy succession mirror state.');
  if (value.sessionMigrations !== undefined && (!Array.isArray(value.sessionMigrations) || value.sessionMigrations.length > 16384 || !once(memo?.lists.migrations, value.sessionMigrations, (migrations: any[]) => {
    if (!migrations.every((item: unknown) => once(memo?.migrations, item, (item: unknown) => {
      if (!record(item) || !string(item.subject)) return false;
      const { subject: _, ...migration } = item;
      const decoded = decodeSessionChannelServerMessageStrictly(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, type: 'session_migrated', migration }));
      return decoded.status === 'ok' && item.from.hostId === item.to.hostId && item.from.providerId === item.to.providerId && starKey(item.from) !== starKey(item.to);
    })) || !unique(migrations, (item: SavedSessionMigration) => JSON.stringify([item.subject, item.id]))) return false;
    const counts = new Map<string, number>();
    for (const item of migrations) { const count = (counts.get(item.subject) ?? 0) + 1; if (count > 1024) return false; counts.set(item.subject, count); }
    return true;
  }))) return invalid();
  if (value.sessionStars !== undefined && (!Array.isArray(value.sessionStars) || value.sessionStars.length > 16384 || !once(memo?.lists.stars, value.sessionStars, (stars: any[]) => {
    if (!stars.every((item: unknown) => once(memo?.stars, item, (item: unknown) => record(item) && string(item.subject) && validSessionStar(item)))
      || !unique(stars, (item: SavedSessionStar) => JSON.stringify([item.subject, starKey(item)]))) return false;
    const counts = new Map<string, number>();
    for (const item of stars) { const count = (counts.get(item.subject) ?? 0) + 1; if (count > MAX_USER_STARS) return false; counts.set(item.subject, count); }
    return true;
  }))) return invalid();
  if (value.sessionReads !== undefined && (!Array.isArray(value.sessionReads) || value.sessionReads.length > MAX_SESSION_READS || !once(memo?.lists.reads, value.sessionReads, (reads: any[]) => {
    if (!reads.every((item: unknown) => once(memo?.reads, item, (item: unknown) => {
      if (!record(item) || !string(item.subject)) return false;
      const { subject: _, ...read } = item;
      return isSessionRead(read);
    })) || !unique(reads, (item: SavedSessionRead) => JSON.stringify([item.subject, item.hostId, item.providerId, item.nativeSessionId]))) return false;
    const counts = new Map<string, number>();
    for (const item of reads) { const count = (counts.get(item.subject) ?? 0) + 1; if (count > SESSION_READ_LIMIT) return false; counts.set(item.subject, count); }
    return true;
  }))) return invalid();
  if (value.sessionDrafts !== undefined && (!Array.isArray(value.sessionDrafts) || value.sessionDrafts.length > MAX_SESSION_DRAFTS || !once(memo?.lists.drafts, value.sessionDrafts, (drafts: any[]) => {
    if (!drafts.every((item: unknown) => once(memo?.drafts, item, (item: unknown) => {
      if (!record(item) || !string(item.subject)) return false;
      const { subject: _, ...draft } = item;
      return isSessionDraft(draft);
    })) || !unique(drafts, (item: SavedSessionDraft) => JSON.stringify([item.subject, item.hostId, item.providerId, item.nativeSessionId]))) return false;
    const counts = new Map<string, number>();
    for (const item of drafts) { const count = (counts.get(item.subject) ?? 0) + 1; if (count > SESSION_DRAFT_LIMIT) return false; counts.set(item.subject, count); }
    return true;
  }))) return invalid();
  if (value.pushSubscriptions !== undefined && (!Array.isArray(value.pushSubscriptions) || value.pushSubscriptions.length > MAX_PUSH_SUBSCRIPTIONS || !once(memo?.lists.push, value.pushSubscriptions, (subscriptions: any[]) => {
    if (!subscriptions.every((item: unknown) => once(memo?.push, item, (item: unknown) => {
      if (!record(item) || !string(item.subject) || !string(item.device, 128) || !time(item.createdAt) || !time(item.updatedAt)) return false;
      const { subject: _subject, device: _device, createdAt: _created, updatedAt: _updated, ...subscription } = item;
      return isPushSubscriptionRequest(subscription);
    })) || !unique(subscriptions, (item: SavedPushSubscription) => JSON.stringify([item.subject, item.device])) || !unique(subscriptions, (item: SavedPushSubscription) => item.endpoint)) return false;
    const counts = new Map<string, number>();
    for (const item of subscriptions) { const count = (counts.get(item.subject) ?? 0) + 1; if (count > PUSH_DEVICE_LIMIT) return false; counts.set(item.subject, count); }
    return true;
  }))) return invalid();
  if (value.outbox !== undefined && (!Array.isArray(value.outbox) || value.outbox.length > MAX_OUTBOX || !once(memo?.lists.outbox, value.outbox, (entries: any[]) => {
    if (!entries.every((item: unknown) => once(memo?.outbox, item, (item: unknown) => {
      if (!record(item) || !string(item.subject) || item.claimedAt !== undefined && !time(item.claimedAt)) return false;
      const { subject: _, claimedAt: __, ...entry } = item;
      return isOutboxEntry(entry);
    })) || !unique(entries, (item: SavedOutboxEntry) => item.id)) return false;
    const counts = new Map<string, number>();
    for (const item of entries) { const count = (counts.get(item.subject) ?? 0) + 1; if (count > OUTBOX_LIMIT) return false; counts.set(item.subject, count); }
    return true;
  }))) return invalid();
  if (value.sessionReadAccounts !== undefined && (!Array.isArray(value.sessionReadAccounts) || value.sessionReadAccounts.length > 4096
    || !value.sessionReadAccounts.every((item: unknown) => record(item) && Object.keys(item).length === 2 && string(item.subject) && time(item.since))
    || !unique(value.sessionReadAccounts, (item: SavedSessionReadAccount) => item.subject))) return invalid();
  if (value.sessionTitleRevision !== undefined && !time(value.sessionTitleRevision)) return invalid();
  if (value.sessionTitles !== undefined) {
    let hosts: Set<string> | undefined;
    const hosted = (hostId: string) => (hosts ??= new Set(value.tenants.flatMap((tenant: HostedRelayState['tenants'][number]) => tenant.broker.hosts.map(host => host.id)))).has(hostId);
    if (!Array.isArray(value.sessionTitles) || value.sessionTitles.length > MAX_SESSION_TITLES || !value.sessionTitles.every((session: unknown) => once(memo?.titles, session, (session: unknown) =>
      decodeSessionChannelServerMessageStrictly(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, type: 'session_title_updated', session })).status === 'ok')
      && record(session) && session.revision <= (value.sessionTitleRevision ?? 0) && hosted(session.hostId)) || !unique(value.sessionTitles, starKey)) return invalid();
  }
  // Progress needs version 7; past that, its validity does not depend on the version.
  if (!value.tenants.every((tenant: HostedRelayState['tenants'][number]) => (tenant.favoritesSuccession === undefined || value.version >= 7)
    && once(memo?.progress, tenant, tenant => validFavoritesSuccession({ version: value.version, tenants: [tenant] } as HostedRelayState)))) return invalid();
  // Each Favorites tree is checked against every star, so remember the pair of collections that passed.
  const trees = value.favoritesTrees, stars = value.sessionStars;
  const pairs = memo && Array.isArray(trees) ? memo.favorites.get(trees) : undefined;
  if (!(pairs && Array.isArray(stars) && pairs.has(stars))) {
    if (!validFavoritesState(value as HostedRelayState)) return invalid();
    if (memo && Array.isArray(trees) && Object.isFrozen(trees) && Array.isArray(stars) && Object.isFrozen(stars)) {
      let passed = memo.favorites.get(trees);
      if (!passed) memo.favorites.set(trees, passed = new WeakSet());
      passed.add(stars);
    }
  }
  if (value.sessions.some((session: SavedHostedSession) => session.grant.profile !== undefined && (!record(session.grant.profile) || !string(session.grant.profile.name) || (session.grant.profile.email !== undefined && !string(session.grant.profile.email, 320))))) return invalid();
}
/** A Team whose task is a temporary bot's (an earlier build): sub-sessions replaced them, so it is dropped when the state loads and not converted. */
const legacyTaskTeam = (team: unknown) => record(team) && record(team.task) && !isTeamTask(team.task);
/** A Call For Support group, or that feature's saved state, of a Relay older than the folds of bots step 7: removed when it loads. */
const legacySupportTeam = (team: unknown) => record(team) && Object.hasOwn(team, 'callForSupport');
const hasLegacySupport = (value: HostedRelayState) => value.tenants.some(tenant => {
  const broker = tenant.broker as (RemoteHostBrokerState & { callForSupport?: unknown }) | undefined;
  return !!broker && (Object.hasOwn(broker, 'callForSupport') || !!broker.teams?.some(team => legacySupportTeam(team) || legacyTaskTeam(team)));
}) || hasLegacyBotLifetime(value.bots);
/** The validated state with legacy fields removed and Windows normalized; a copy the caller owns. */
function migrateRelayState(value: HostedRelayState): HostedRelayState {
  const migrated = structuredClone(value) as HostedRelayState & { sessionSuccessions?: unknown };
  for (const tenant of migrated.tenants) {
    const broker = tenant.broker as (RemoteHostBrokerState & { callForSupport?: unknown }) | undefined;
    if (!broker) continue;
    // Protect inactive accounts too. Their broker might never open before this state is saved again.
    if (broker.library && needsAboutVersion(broker.library)) broker.library.aboutVersion = 0;
    delete broker.callForSupport;
    if (broker.teams) broker.teams = broker.teams.filter(team => !legacySupportTeam(team) && !legacyTaskTeam(team)).map(withoutLegacyTeamResources);
  }
  if (hasLegacyBotLifetime(migrated.bots)) migrated.bots = dropLegacyBotLifetime(migrated.bots as Array<SavedBot & { lifetime?: string }>);
  for (const tenant of migrated.tenants) if (hasTpmParticipants(tenant.broker?.associations)) { dropTpmParticipants(tenant.broker.associations!); rehashFavoritesProgress(tenant); }
  if (migrated.workspaceWindows) for (const row of migrated.workspaceWindows) if (row.window) row.window = decodeWorkspaceWindow(row.window)!;
  if (hasLegacyTeams(migrated.tenants, migrated.workspaceWindows)) dropLegacyTeams(migrated.tenants, migrated.workspaceWindows ?? []);
  if (migrated.workspaceWindows && needsBotMigration(migrated.workspaceWindows)) migrateBots(migrated.workspaceWindows, migrated.bots ??= [], Date.now());
  delete migrated.sessionSuccessions;
  return migrated;
}
/** load: the state as stored, being loaded; a Team invalid under this Relay is then kept (`team-quarantine.ts`) instead of failing it all. */
export function validateRelayState(value: unknown, auth: HostedAuthOptions, load = false): HostedRelayState {
  checkRelayState(value, auth, undefined, load);
  return migrateRelayState(value);
}
/**
 * validateRelayState for committed state: frozen parts that passed before are not checked again, and a state that needs no
 * migration is returned itself, so its unchanged objects keep their identity for the record cache.
 */
export function checkedRelayState(value: unknown, auth: HostedAuthOptions): HostedRelayState {
  const memo = memoFor(auth);
  checkRelayState(value, auth, memo);
  const normalized = (row: SavedWorkspaceWindow) => {
    if (!row.window) return true;
    let result = memo.normalized.get(row);
    if (result === undefined) {
      result = JSON.stringify(decodeWorkspaceWindow(row.window)) === JSON.stringify(row.window);
      if (Object.isFrozen(row)) memo.normalized.set(row, result);
    }
    return result;
  };
  if (value.tenants.some(({ broker }) => broker.library && needsAboutVersion(broker.library))) return migrateRelayState(value);
  if (Object.hasOwn(value, 'sessionSuccessions') || hasLegacySupport(value) || value.tenants.some(tenant => hasTpmParticipants(tenant.broker?.associations)) || hasLegacyTeams(value.tenants, value.workspaceWindows) || hasLegacyTeamResources(value.tenants) || value.workspaceWindows?.some(row => !normalized(row)) || (value.workspaceWindows !== undefined && needsBotMigration(value.workspaceWindows))) return migrateRelayState(value);
  return value;
}
/** Only the authenticated Node file adapter calls this explicit v1 migration. */
export function migrateLegacyNodeState(value: unknown, auth: HostedAuthOptions): HostedRelayState | undefined {
  if (value === undefined) return undefined;
  if (record(value) && value.version === 1 && auth.provider === 'google') throw new Error('Legacy Gateway state cannot be migrated into Google authentication.');
  if (record(value) && value.version === 1) return validateRelayState({ ...value, version: 2, config: hostedAuthStateConfig(auth), loginChallenges: [], consumedProofs: [] }, auth, true);
  return validateRelayState(value, auth, true);
}
/** Shared normalization for real drafts and disposable complete quote views. */
export function stageRelayState(draft: HostedRelayState, minimumVersion: HostedRelayState['version'], accounting: boolean): void {
  // Read the plain state, so checks over every tenant do not draft what they only read.
  const view = plain(draft);
  const retainAccounting = accounting || view.successionAccounting === true || view.version === 10 || minimumVersion === 10;
  let version = Math.max(view.version, minimumVersion) as HostedRelayState['version'];
  if (view.tenants.some(tenant => tenant.broker.associations)) {
    // The current association version needs no migration; validation checks it like every other version.
    view.tenants.forEach((tenant, index) => {
      if (tenant.broker.associations && tenant.broker.associations.version !== 6) draft.tenants[index]!.broker.associations = migrateBrokerAssociations(tenant.broker.associations);
    });
    if (version < 11) version = 11;
  }
  if (version < 8 && view.tenants.some(tenant => hasHostRecoveryMetadata(tenant.broker))) version = 8;
  if (!retainAccounting && view.tenants.some(tenant => tenant.broker.associations?.freezes.some(row => row.receipt.version === 3))) throw new Error('Native prefix state requires succession accounting.');
  if (retainAccounting) { version = 11; draft.successionAccounting = true; }
  if (draft.version !== version) draft.version = version;
}
export function createRelayState(auth: HostedAuthOptions, storage: RelayStateStore | undefined, failed: () => void, published: () => void, successionEncodingCosts?: SuccessionEncodingCosts,
  observe?: (metrics: RelayStateCommitMetrics) => void) {
  const stored = storage?.initial === undefined || !storage.boardArchives ? storage?.initial : joinBoardArchives(storage.initial, storage.boardArchives.initial);
  const initial = stored === undefined ? emptyRelayState(auth) : validateRelayState(stored, auth, true);
  // Authority leases must be confirmed again after every runtime restart.
  initial.sessions = initial.sessions.map(value => ({ ...value, grant: { ...value.grant, expiresAt: 0 } }));
  let current: HostedRelayState = freeze(initial, true);
  if (successionEncodingCosts !== undefined || current.version === 10 || current.successionAccounting === true) {
    requireSuccessionEncodingCosts(successionEncodingCosts);
    const candidate = committed.produce(current, draft => { stageRelayState(draft, current.version, true); });
    try { assertSuccessionCapacity(candidate, successionEncodingCosts); }
    catch (error) { if (isSuccessionCapacityError(error)) throw new Error(`Cannot activate succession accounting: ${error.message}`); throw error; }
  }
  let queue: Promise<unknown> = Promise.resolve(); let unavailable = false; let closed = false;
  function assertAvailable() { if (closed || unavailable) throw new Error('Relay state is unavailable.'); }
  return {
    /** The committed state. It is deeply frozen: change it only through mutate. */
    read: () => current,
    assertAvailable,
    mutate<T>(change: (draft: HostedRelayState) => T): Promise<T> {
      const operation = queue.then(async () => {
        assertAvailable();
        const started = performance.now();
        let result!: T;
        // Only what the change touches is copied; the rest of the next state is the committed objects themselves.
        const next = committed.produce(current, draft => {
          result = detached(change(draft));
          stageRelayState(draft, current.version, successionEncodingCosts !== undefined || current.successionAccounting === true);
        });
        const changed = performance.now();
        if (next.successionAccounting) requireSuccessionEncodingCosts(successionEncodingCosts);
        if (successionEncodingCosts) assertSuccessionCapacity(next, successionEncodingCosts);
        const measured = performance.now();
        // The mutation queue holds the old version stable until its recovery point is durable.
        if (storage?.protectInboxHandoffs && current.tenants !== next.tenants) await storage.protectInboxHandoffs(current, next);
        let stats: void | RelayStateCommitStats;
        try {
          if (storage?.boardArchives) { const parts = splitBoardArchives(next); stats = await storage.commit(parts.state, parts.archives); }
          else stats = await storage?.commit(next);
        }
        catch (error) { unavailable = true; failed(); throw error; }
        const stored = performance.now();
        current = next; published();
        try { observe?.({ durationMs: stored - started, changeMs: changed - started, capacityMs: measured - changed, storeMs: stored - measured, ...(stats ? { store: stats } : {}) }); }
        catch { /* Diagnostics never affect a commit. */ }
        return result;
      });
      queue = operation.catch(() => undefined); return operation;
    },
    async close() { closed = true; await queue; await storage?.close?.(); },
  };
}
export type RelayState = ReturnType<typeof createRelayState>;
