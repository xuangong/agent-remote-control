import { createWindowWorkspaces } from './window-workspaces.js';
import { memoryAttachmentStorage, PortableAttachmentStore, type AttachmentStore } from './attachments.js';
import { HostedRecordCache, measureHostedSnapshot } from './record-codec.js';
import { committed } from './drafts.js';
import { handleWindowRequest } from './window-routes.js';
import { projectSuccessionFavorites } from './favorites-succession.js';
import { createSuccessionReplay } from './session-successions.js';
import { createDiagnosticJournal } from './diagnostic-journal.js';
import type { RelayDiagnosticStore, RelayDiagnosticContext } from '@orchardworks/agent-remote-protocol/model';
import { createFavorites } from './favorites.js';
import { createSessionTitles, pruneSessionTitles } from './session-titles.js';
import { createSessionMigrations } from './session-migrations.js';
import { createSessionReads, SessionReadsError } from './session-reads.js';
import { createSessionDrafts, SessionDraftsError } from './session-drafts.js';
import { createSessionOutbox, OutboxError } from './session-outbox.js';
import { createRelayPush } from './push/relay-push.js';
import type { PushConfiguration } from './push/push-config.js';
import type { ReminderState } from './push/push-reminders.js';
import { PROTOCOL_VERSION, encodeSessionChannelServerMessage, SESSION_STATE_LIMIT, stateWithoutBackground, type SessionChannelServerMessage, type SessionRead, type SessionStateHost, type SessionStateRef, type SessionStateUpdate } from '@orchardworks/agent-remote-protocol';
import { acceptSessionChannel, createWindowView, HOOK_BODY_LIMIT, HOOK_CALLS_PER_HOUR, HOOK_GITHUB_BODY_LIMIT } from '@orchardworks/agent-remote-protocol';
import { createSessionStars, StarError } from './session-stars.js';
import { sessionSubscriptionRefusal, unavailableRoute } from '@orchardworks/agent-remote-protocol/model';
import { createSecurityPolicy } from './security.js';
import { authenticationFailure } from './auth-error.js';
import { cliApprovalPage, createCliAuthorizations } from './cli-access.js';
import { authenticationCallback } from './auth-callback.js';
import { controllerPath, readControllerLocation } from '@orchardworks/agent-remote-protocol/model';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createHostBroker, USER_STREAM_LIMIT, type RemoteHostBrokerState, type HostBrokerOptions } from './broker.js';
import type { JournalStore } from '@orchardworks/agent-remote-journal';
import { createHostJournals, type HostJournals } from './host-journals.js';
import { createStreamPreemption } from './stream-preemption.js';
import { createGatewayControlVerifier } from './control.js';
import { SharingError } from './host-sharing.js';
import { createHostedSessions } from './sessions.js';
import { createAuthenticationProvider } from './auth-provider.js';
import { createGoogleLogin } from './google-auth.js';
import { authorityOutageGraceMs, localAuthorityLifetimeMs, resolveHostedAuth, hostedAuthMetadata, type HostedAuthOptions } from './hosted-auth.js';
import { queryGatewayAuthority, type AuthorityDiagnostic } from './authority.js';
import { provisionGatewayHostKey, revokeGatewayHostKey, validateBootstrapBody } from './host-bootstrap.js';
import { createRelayState, stageRelayState, type HostedRelayState, type RelayStateCommitMetrics, type RelayStateStore } from './state.js';
import { assertSuccessionCapacity, isSuccessionCapacityError, type SuccessionEncodingCosts } from './succession-capacity.js';
import { createTimerRelayScheduler, type RelayScheduler } from './scheduler.js';
import { createDeviceTrust } from './gateway-trusted-devices.js';
import { readJson } from './request.js';
import { createSubdomainPreviewAccess } from './preview-subdomain-access.js';
import { previewDomainOrigin, isPreviewDomain } from './preview-domain.js';
import { PreviewNameError } from './preview-names.js';
import { previewFrameScript } from './preview-frame.js';
import { createPreviewAccess } from './preview-access.js';
import { previewRequest, previewResponseHeaders } from './preview-http.js';
import { previewTrafficBody, previewTrafficSocket } from './preview-traffic.js';
import { adaptPreviewContent, PreviewContentError } from './preview-content.js';
import type { TunnelSocket } from '@orchardworks/agent-remote-tunnel';
import { defaultBrokerScheduler, type BrokerRequestContext, type BrokerScheduler, type RelaySocket } from './transport.js';
import { createListSignals, type ListFingerprints, type ListSignalChannel } from './list-signals.js';
import { gatewayCookieName, readGatewayCookie, validateGatewayOrigin, verifyGatewayGrant, type HostedGrant } from './auth.js';

export type HostedRelayOptions = HostedAuthOptions & {
  /** Unpublished integration; native readiness remains independently required. */
  successionEnrollment?: true;
  /** Optional selector inside configured accounting; absent costs keep fresh preparation disabled. */
  successionProjectionAllowance?: HostBrokerOptions['successionProjectionAllowance'];
  /** Trusted composition only; does not certify native producers or enable SQL effects. */
  successionEncodingCosts?: SuccessionEncodingCosts;
  previewOrigin?: string;
  previewDomain?: string;
  updateRecoveryKey?: string;
  teamRegistration?: HostBrokerOptions['teamRegistration'];
  storage?: RelayStateStore;
  diagnosticStorage?: RelayDiagnosticStore;
  /** Where Host session journals are kept; absent, no Controller is granted journals. Journals of every account share it, keyed by Host. */
  journals?: JournalStore;
  /** A journal service built elsewhere, such as one that reaches journal partitions; used instead of `journals`. */
  journalService?: HostJournals;
  /** Where each account keeps the files its bots attach to messages, by account namespace; in memory when absent. */
  attachments?: (namespace: string) => AttachmentStore;
  diagnosticContext?: RelayDiagnosticContext;
  scheduler?: RelayScheduler;
  /** The timers of each account's Broker: credential expiry, heartbeats and deadlines. Defaults to real timers. */
  brokerScheduler?: BrokerScheduler;
  maxTenants?: number;
  /** How often a list's change is told to pages that asked (`lists_changed`), in milliseconds; one second unless given. */
  listSignalMs?: number;
  /** Window long-poll wait in milliseconds, from 1 to 25000. Defaults to 25000. */
  windowChangesWaitMs?: number;
  clientAddress?(request: Request): string;
  keyLifetimeMs?: number;
  /** Local Devbox sign-in cannot confer device trust. */
  disableDeviceTrust?: boolean;
  /** Trusted composition may override the additional interactive sign-in requirement. */
  recentAuthentication?(grant: HostedGrant): boolean | undefined;
  /** The deadlines of a connected Host's registration and heartbeat; a host composition lets tests shorten them. */
  hostLiveness?: Pick<HostBrokerOptions, 'heartbeatIntervalMs' | 'heartbeatTimeoutMs' | 'heartbeatMissedBeats' | 'registrationDeadlineMs' | 'reconnectGraceMs' | 'reconnectWaitMs'>;
  /** Where the Relay reads Controller releases; a host composition without GitHub access (a local stack) supplies its own. */
  controllerReleases?: HostBrokerOptions['controllerReleases'];
  /** How long access last confirmed by an unreachable account authority stays usable, from 0 to one hour. */
  authorityOutageGraceMs?: number;
  /** Operator diagnostics of each Relay state commit; no account or content data. */
  onStateCommit?(metrics: RelayStateCommitMetrics): void;
  /** Encoded bytes of the Relay state that Team changes may not grow beyond. Defaults to RELAY_STATE_BYTES with storage. */
  maximumStateBytes?: number;
  /** Web Push reminders: the VAPID key pair and subject (push-config.ts). Absent, the Relay sends no pushes and says so to pages. */
  push?: PushConfiguration;
  /** Told once when the push configuration cannot be used, such as a key pair whose halves do not belong together. */
  onPushProblem?(problem: string): void;
}
/**
 * The Relay state Team changes may grow to, in encoded bytes. Its other parts are bounded by their counts; Teams by their
 * number and each Team's own bound, which together allow far more. The runtime holds the state about three times over
 * (the copy it loaded, the current objects and their encodings), so this stays well inside a Durable Object's 128 MB.
 */
export const RELAY_STATE_BYTES = 16 * 1024 * 1024;
/** Above this share of the bound, a Team change removes the account's idle support groups to make room. */
const RETAINED_STATE = 0.75;
type Tenant = { subject: string; namespace: string; authorityUntil: number; authorityRefreshAt: number; authorityDenied: boolean; authorityConfirmedAt?: number;
  checking?: Promise<'active' | 'denied' | 'unavailable'>; broker: ReturnType<typeof createHostBroker>; expiresAt: number };
export function createHostedRelay(options: HostedRelayOptions) {
  const auth = resolveHostedAuth(options);
  // One store of files for each account, kept as long as the Relay runs.
  const attachmentStores = new Map<string, AttachmentStore>();
  const windowChangesWaitMs = options.windowChangesWaitMs === undefined ? 25000 : options.windowChangesWaitMs;
  if (!Number.isSafeInteger(windowChangesWaitMs) || windowChangesWaitMs < 1 || windowChangesWaitMs > 25000) throw new Error('Window changes wait must be an integer between 1 and 25000 milliseconds.');
  const tenants = new Map<string, Tenant>();
  const diagnostics = createDiagnosticJournal({storage:options.diagnosticStorage,context:options.diagnosticContext});
  const hostKeyOperations = new Map<string, Promise<unknown>>();
  /** What a channel was last sent of each Host and session state; a fresh feed starts with a snapshot. facts: it asked for reply facts. */
  type StateFeed = { snapshot: boolean; facts: boolean; /** The page knows the background state (background=1). */ background: boolean; hosts: Map<string, string>; entries: Map<string, string> };
  /** What a channel was last sent of its account's read positions; a fresh feed starts with a snapshot. */
  /** What a channel was last told of each read position: its time, and `!` after it while it is marked unread. */
  // `marks`: the channel asked for `reads=2`, so its frames carry the owner's marks as unread; a page built before marks asked for
  // `reads=1` and reads positions alone, since its schema rejects a field it does not know.
  type ReadFeed = { snapshot: boolean; marks: boolean; since?: number; positions: Map<string, string> };
  /** What a channel was last sent of each draft: its revision. */
  type DraftFeed = { snapshot: boolean; revisions: Map<string, number> };
  /** What a channel was last sent of each outbox entry, encoded. */
  type OutboxFeed = { snapshot: boolean; entries: Map<string, string> };
  /** What a channel was last sent of each group of its account: its revision. */
  type GroupFeed = { snapshot: boolean; revisions: Map<string, number> };
  const browserChannels = new Map<RelaySocket, { subject: string; expiresAt(): number; migrations?: Set<string>; titles?: Map<string, string>; successions?: Set<string>; states?: StateFeed; reads?: ReadFeed; drafts?: DraftFeed; outbox?: OutboxFeed; groups?: GroupFeed; lists?: ListSignalChannel }>();
  // Pages that asked (lists=1) are told which lists changed instead of polling them; each list is read at most once a second per account.
  const listSignals = createListSignals({ timers: options.brokerScheduler ?? defaultBrokerScheduler, now: () => Date.now(), ...(options.listSignalMs !== undefined ? { signalMs: options.listSignalMs } : {}),
    channels: () => [...browserChannels].filter(([socket, channel]) => channel.lists && socket.readyState === 1).map(([, channel]) => channel.lists!),
    fingerprints: subject => {
      const parts: ListFingerprints[] = [...tenants.values()].map(owned => owned.broker.listFingerprints(subject));
      const joined = (list: keyof ListFingerprints): unknown[] => parts.flatMap(part => [...part[list]]);
      return { hosts: joined('hosts'), teams: joined('teams'), chains: joined('chains'), relations: joined('relations') };
    } });
  const userStreamCount = (subject: string) => [...tenants.values()].reduce((sum, owned) => sum + owned.broker.activeStreamCount(subject), 0);
  const preemption = createStreamPreemption(userStreamCount, USER_STREAM_LIMIT);
  const scheduler = options.scheduler ?? createTimerRelayScheduler();
  const durable = options.storage !== undefined;
  if ((options.journals || options.journalService) && !durable) throw new Error('Session journals need durable Relay state: without it a deletion could be lost.');
  const journalService = options.journalService ?? (options.journals ? createHostJournals({ store: options.journals }) : undefined);
  const accountBacked = durable || auth.provider === 'google';
  const cookieFlags = `Path=/; HttpOnly; SameSite=Strict${auth.origin.startsWith('https:') ? '; Secure' : ''}`;
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  let closing = false; let failed = false; let initialized = false; let refreshing: Promise<void> | undefined;
  let scheduling: Promise<unknown> = Promise.resolve();
  let renewalAt = Date.now() + 60_000;
  const state = createRelayState(auth, options.storage, failClosed, published, options.successionEncodingCosts, options.onStateCommit);
  const maximumStateBytes = options.maximumStateBytes ?? (options.storage ? RELAY_STATE_BYTES : undefined);
  if (maximumStateBytes !== undefined && (!Number.isSafeInteger(maximumStateBytes) || maximumStateBytes < 1)) throw new Error('Relay state bound must be a positive integer.');
  // The committed state's encoded bytes; accounting has just measured it, so this reuses its encodings.
  const stateCache = new HostedRecordCache();
  const stateBytes = () => (options.successionEncodingCosts?.measureSnapshot(state.read(), 'actual').costs ?? measureHostedSnapshot(state.read(), auth, stateCache))
    .reduce((total, cost) => total + cost.byteLength, 0);
  const stateRoom = maximumStateBytes === undefined ? undefined : () => {
    const bytes = stateBytes();
    return { growth: maximumStateBytes - bytes, retention: Math.floor(maximumStateBytes * RETAINED_STATE) - bytes };
  };
  const authentication = createAuthenticationProvider(auth, state);
  const outageGraceMs = options.authorityOutageGraceMs ?? authorityOutageGraceMs;
  if (!Number.isSafeInteger(outageGraceMs) || outageGraceMs < 0 || outageGraceMs > 3_600_000) throw new Error('Authority outage grace must be from 0 to 3600000 milliseconds.');
  const sessions = createHostedSessions(auth, state, durable, authentication, outageGraceMs);
  const googleLogin = auth.provider === 'google' ? createGoogleLogin(auth, state) : undefined;
  const starAccess = (subject: string, item: import('./session-stars.js').StarIdentity) => {
    const broker = [...tenants.values()].find(value => value.broker.canStarSession(item, subject))?.broker;
    const host = broker?.visibleHosts(subject).find(host => host.id === item.hostId);
    return host ? { online: host.online, hostName: host.name, canRename: host.providers.some(provider => provider.providerId === item.providerId && provider.sessionRename === true) } : undefined;
  };
  const stars = createSessionStars(state, starAccess);
  const successionLocator = (snapshot: import('./state.js').HostedRelayState, subject: string, hostId: string, source: import('@orchardworks/agent-remote-protocol').NativeSessionRef) => {
    const saved = snapshot.tenants.find(tenant => tenant.subject === subject);
    const owned = saved && tenants.get(saved.namespace);
    const host = saved?.broker.hosts.find(host => host.id === hostId);
    if (!owned || owned.subject !== subject || !owned.broker.canAccessHost(hostId, subject) || host?.installationId !== source.controllerId
      || !host.providers.some(provider => provider.providerId === source.providerId)) return undefined;
    return { hostId: host.id, providerId: source.providerId, nativeSessionId: source.nativeSessionId };
  };
  const favorites = createFavorites(state, starAccess, (snapshot, subject, hostId, source) => !!successionLocator(snapshot, subject, hostId, source));
  const windows = createWindowWorkspaces(state, (subject, binding) => [...tenants.values()].some(value => value.broker.canStarSession(binding, subject)), Date.now,
    binding => { for (const value of tenants.values()) { const parent = value.broker.parentSessionOf(binding); if (parent !== undefined) return parent; } return undefined; },
    binding => { for (const value of tenants.values()) { const owner = value.broker.workParentOf(binding); if (owner !== undefined) return owner; } return undefined; });
  const sessionTitles = createSessionTitles(state, (subject, item) => [...tenants.values()].some(value => value.broker.canStarSession(item, subject)));
  const successions = createSuccessionReplay(() => state.read(), (subject, hostId, source) => successionLocator(state.read(), subject, hostId, source));
  const migrations = createSessionMigrations(state, (subject, item) => [...tenants.values()].some(value => value.broker.canStarSession(item, subject)));
  const sessionReads = createSessionReads(state);
  /** Shares the account's read positions: everything in a snapshot, then the positions that advanced or changed their mark. */
  function publishReads(socket: RelaySocket, channel: { subject: string; reads?: ReadFeed }) {
    const feed = channel.reads;
    if (!feed || socket.readyState !== 1) return;
    const kept = sessionReads.read(channel.subject);
    const current = feed.marks ? kept : { ...kept, reads: kept.reads.map(({ markedUnread: _mark, ...position }) => position) };
    const key = (read: { hostId: string; providerId: string; nativeSessionId: string }) => JSON.stringify([read.hostId, read.providerId, read.nativeSessionId]);
    const told = (read: SessionRead) => `${read.readAt}${read.markedUnread ? '!' : ''}`;
    const advanced = feed.snapshot ? current.reads : current.reads.filter(read => feed.positions.get(key(read)) !== told(read));
    if (!feed.snapshot && !advanced.length && feed.since === current.since) return;
    const encoded = encodeSessionChannelServerMessage({ protocolVersion: PROTOCOL_VERSION, type: 'session_reads', ...(feed.snapshot ? { snapshot: true as const } : {}),
      ...(current.since === undefined ? {} : { since: current.since }), reads: advanced });
    if (encoded.status !== 'ok') return;
    feed.snapshot = false; feed.since = current.since;
    for (const read of advanced) feed.positions.set(key(read), told(read));
    try { socket.send(encoded.json); } catch { socket.close(1011, 'Read position delivery failed'); }
  }
  const sessionDrafts = createSessionDrafts(state);
  /** Shares the account's drafts: everything in a snapshot, then the drafts whose revision changed. */
  function publishDrafts(socket: RelaySocket, channel: { subject: string; drafts?: DraftFeed }) {
    const feed = channel.drafts;
    if (!feed || socket.readyState !== 1) return;
    const current = sessionDrafts.read(channel.subject).drafts;
    const key = (draft: { hostId: string; providerId: string; nativeSessionId: string }) => JSON.stringify([draft.hostId, draft.providerId, draft.nativeSessionId]);
    const changed = feed.snapshot ? current : current.filter(draft => feed.revisions.get(key(draft)) !== draft.revision);
    if (!feed.snapshot && !changed.length) return;
    const encoded = encodeSessionChannelServerMessage({ protocolVersion: PROTOCOL_VERSION, type: 'session_drafts', ...(feed.snapshot ? { snapshot: true as const } : {}), drafts: changed });
    if (encoded.status !== 'ok') return;
    feed.snapshot = false;
    for (const draft of changed) feed.revisions.set(key(draft), draft.revision);
    try { socket.send(encoded.json); } catch { socket.close(1011, 'Draft delivery failed'); }
  }
  const sessionOutbox = createSessionOutbox(state, {
    canQueue: (subject, hostId) => [...tenants.values()].some(tenant => tenant.broker.outboxHost(hostId, subject)),
    ready: hostId => { for (const tenant of tenants.values()) tenant.broker.outboxReady(hostId); },
  });
  /** Shares the account's outbox: everything in a snapshot, then the entries that changed and the IDs of the ones that left. */
  function publishOutbox(socket: RelaySocket, channel: { subject: string; outbox?: OutboxFeed }) {
    const feed = channel.outbox;
    if (!feed || socket.readyState !== 1) return;
    const current = sessionOutbox.list(channel.subject).entries, encoded = new Map(current.map(entry => [entry.id, JSON.stringify(entry)]));
    const changed = feed.snapshot ? current : current.filter(entry => feed.entries.get(entry.id) !== encoded.get(entry.id));
    const removed = feed.snapshot ? [] : [...feed.entries.keys()].filter(id => !encoded.has(id));
    if (!feed.snapshot && !changed.length && !removed.length) return;
    const frame = encodeSessionChannelServerMessage({ protocolVersion: PROTOCOL_VERSION, type: 'session_outbox', ...(feed.snapshot ? { snapshot: true as const } : {}), entries: changed, ...(removed.length ? { removed } : {}) });
    if (frame.status !== 'ok') return;
    feed.snapshot = false; feed.entries = encoded;
    try { socket.send(frame.json); } catch { socket.close(1011, 'Outbox delivery failed'); }
  }
  /**
   * Shares the account's group catalog: every group's revision in a snapshot, then the groups whose revision advanced and the ones deleted,
   * so a page reads its catalog again when a bot joins or leaves a group it does not have open.
   */
  function publishGroups(socket: RelaySocket, channel: { subject: string; groups?: GroupFeed }) {
    const feed = channel.groups;
    if (!feed || socket.readyState !== 1) return;
    const current = windows.revisions(channel.subject);
    const changed = [...current].filter(([id, revision]) => feed.snapshot || feed.revisions.get(id) !== revision).map(([id, revision]) => ({ id, revision }));
    const removed = feed.snapshot ? [] : [...feed.revisions.keys()].filter(id => !current.has(id));
    if (!feed.snapshot && !changed.length && !removed.length) return;
    const frame = encodeSessionChannelServerMessage({ protocolVersion: PROTOCOL_VERSION, type: 'window_groups', ...(feed.snapshot ? { snapshot: true as const } : {}), groups: changed, ...(removed.length ? { removed } : {}) });
    if (frame.status !== 'ok') return;
    feed.snapshot = false; feed.revisions = current;
    try { socket.send(frame.json); } catch { socket.close(1011, 'Group catalog delivery failed'); }
  }
  /** The session states an account may see, each Host once, as its channels share them. */
  function visibleStates(subject: string): ReminderState[] {
    const seen = new Set<string>(), states: ReminderState[] = [];
    for (const tenant of tenants.values()) for (const host of tenant.broker.sessionStates(subject)) {
      if (seen.has(host.hostId)) continue;
      seen.add(host.hostId);
      for (const state of host.states) states.push({ hostId: host.hostId, providerId: state.providerId, nativeSessionId: state.nativeSessionId, state: state.state, changedAt: state.changedAt,
        ...(state.replyAt === undefined ? {} : { replyAt: state.replyAt }), ...(state.preview === undefined ? {} : { preview: state.preview }) });
    }
    return states;
  }
  const push = createRelayPush({ state, ...(options.push ? { configuration: options.push } : {}), states: visibleStates,
    groups: subject => windows.list({ subject }).groups, reads: subject => sessionReads.read(subject), signedIn: (subject, device) => sessions.signedIn(subject, device),
    onProblem: problem => options.onPushProblem?.(problem) });
  let successionPublishing: Promise<void> = Promise.resolve();
  function publishSuccessions(socket: RelaySocket, channel: { subject: string; expiresAt(): number; successions?: Set<string> }) {
    if (!channel.successions) return;
    successionPublishing = successionPublishing.then(async () => {
      if (closing || failed || socket.readyState !== 1 || channel.expiresAt() <= Date.now()) return;
      const owned = [...tenants.values()].find(tenant => tenant.subject === channel.subject);
      if (!owned || await activeOwner(owned) !== 'active' || closing || failed || browserChannels.get(socket) !== channel || owned.subject !== channel.subject || channel.expiresAt() <= Date.now() || socket.readyState !== 1) return;
      for (const succession of successions.entries(channel.subject)) {
        const key = JSON.stringify([succession.projection.role.id, succession.projection.role.revision, succession.projection.receipt.operationId]);
        if (channel.successions!.has(key)) continue;
        if (socket.readyState !== 1 || channel.expiresAt() <= Date.now() || owned.authorityUntil <= Date.now() && accountBacked) return;
        const encoded = encodeSessionChannelServerMessage({ protocolVersion: PROTOCOL_VERSION, type: 'session_succession_committed', succession });
        if (encoded.status !== 'ok') { socket.close(1011, 'Succession replay unavailable'); return; }
        if ((socket.bufferedAmount ?? 0) + Buffer.byteLength(encoded.json) > 16 * 1024 * 1024) { socket.close(1013, 'Succession replay backlog'); return; }
        try { socket.send(encoded.json); channel.successions!.add(key); } catch { socket.close(1011, 'Succession replay failed'); return; }
      }
    }).catch(() => { socket.close(1011, 'Succession replay unavailable'); });
  }
  function publishMigrations(socket: RelaySocket, channel: { subject: string; migrations?: Set<string> }) {
    if (!channel.migrations || socket.readyState !== 1) return;
    for (const migration of migrations.list(channel.subject)) {
      if (channel.migrations.has(migration.id)) continue;
      const encoded = encodeSessionChannelServerMessage({ protocolVersion: PROTOCOL_VERSION, type: 'session_migrated', migration });
      if (encoded.status !== 'ok') continue;
      if ((socket.bufferedAmount ?? 0) + encoded.json.length * 3 > 16 * 1024 * 1024) { socket.close(1013, 'Migration backlog'); return; }
      try { socket.send(encoded.json); channel.migrations.add(migration.id); } catch { socket.close(1011, 'Migration delivery failed'); return; }
    }
  }
  function publishTitles(socket: RelaySocket, channel: { subject: string; titles?: Map<string, string> }) {
    if (!channel.titles || socket.readyState !== 1) return;
    const snapshot = favorites.list(channel.subject);
    const keys = new Set<string>();
    const titles = new Map(sessionTitles.list(channel.subject).map(session => [JSON.stringify([session.hostId, session.providerId, session.nativeSessionId]), session]));
    for (const star of snapshot.stars) {
      const key = JSON.stringify([star.hostId, star.providerId, star.nativeSessionId]);
      if (star.available && !titles.has(key)) {
        const { hostId, providerId, nativeSessionId, title } = star;
        titles.set(key, { hostId, providerId, nativeSessionId, title, revision: snapshot.revision });
      }
    }
    for (const session of titles.values()) {
      const { hostId, providerId, nativeSessionId, title } = session;
      const key = JSON.stringify([hostId, providerId, nativeSessionId]); keys.add(key);
      if (channel.titles.get(key) === title) continue;
      const encoded = encodeSessionChannelServerMessage({ protocolVersion: PROTOCOL_VERSION, type: 'session_title_updated', session });
      if (encoded.status !== 'ok') continue;
      if ((socket.bufferedAmount ?? 0) + encoded.json.length * 3 > 16 * 1024 * 1024) { socket.close(1013, 'Title update backlog'); return; }
      try { socket.send(encoded.json); channel.titles.set(key, title); } catch { socket.close(1011, 'Title update delivery failed'); return; }
    }
    for (const key of channel.titles.keys()) if (!keys.has(key)) channel.titles.delete(key);
  }
  /** Shares the session states of every Host the channel's subject may use, sending only what changed since last time. */
  function publishStates(socket: RelaySocket, channel: { subject: string; states?: StateFeed }) {
    const feed = channel.states;
    if (!feed || socket.readyState !== 1) return;
    const at = Date.now(), hosts: SessionStateHost[] = [], states: SessionStateUpdate[] = [], removed: SessionStateRef[] = [];
    const seenHosts = new Set<string>(), seenStates = new Set<string>();
    for (const tenant of tenants.values()) for (const host of tenant.broker.sessionStates(channel.subject)) {
      if (seenHosts.has(host.hostId)) continue;
      seenHosts.add(host.hostId);
      const hostValue = JSON.stringify([host.online, host.confirmedAt, host.reconnectingMs !== undefined]);
      if (feed.snapshot || feed.hosts.get(host.hostId) !== hostValue) {
        hosts.push({ hostId: host.hostId, online: host.online, ...(host.reconnectingMs === undefined ? {} : { reconnectingMs: host.reconnectingMs }), ...(host.confirmedAt === undefined ? {} : { confirmedAgeMs: Math.max(0, at - host.confirmedAt) }) });
        feed.hosts.set(host.hostId, hostValue);
      }
      for (const { changedAt, ...reported } of host.states) {
        // Reply facts reach only the channels that asked for them, and only their changes are news to those channels.
        const { replyAt, preview, resident, openFailure, staleWaiting: _staleWaiting, ...known } = reported;
        const plain = feed.background ? known : { ...known, state: stateWithoutBackground(known.state) }, state = feed.facts ? { ...plain, ...(replyAt === undefined ? {} : { replyAt }), ...(preview === undefined ? {} : { preview }), ...(resident ? { resident } : {}), ...(openFailure ? { openFailure } : {}) } : plain;
        const id = JSON.stringify([host.hostId, state.providerId, state.nativeSessionId]);
        const value = JSON.stringify([state.state, state.updatedAt, changedAt, ...feed.facts ? [replyAt, preview, resident, openFailure] : []]);
        seenStates.add(id);
        if (!feed.snapshot && feed.entries.get(id) === value) continue;
        states.push({ hostId: host.hostId, ...state, ageMs: Math.max(0, at - changedAt) });
        feed.entries.set(id, value);
      }
    }
    for (const id of feed.entries.keys()) if (!seenStates.has(id)) {
      const [hostId, providerId, nativeSessionId] = JSON.parse(id) as [string, string, string];
      removed.push({ hostId, providerId, nativeSessionId }); feed.entries.delete(id);
    }
    // A Host the subject may no longer use reads as offline.
    for (const hostId of feed.hosts.keys()) if (!seenHosts.has(hostId)) { hosts.push({ hostId, online: false }); feed.hosts.delete(hostId); }
    if (!feed.snapshot && !hosts.length && !states.length && !removed.length) return;
    const frames: SessionChannelServerMessage[] = [];
    const chunk = SESSION_STATE_LIMIT;
    for (let index = 0; index === 0 || index < Math.max(states.length, removed.length); index += chunk) {
      frames.push({ protocolVersion: PROTOCOL_VERSION, type: 'session_states', ...(index === 0 && feed.snapshot ? { snapshot: true as const } : {}),
        ...(index === 0 && hosts.length ? { hosts } : {}), ...(states.length > index ? { states: states.slice(index, index + chunk) } : {}),
        ...(removed.length > index ? { removed: removed.slice(index, index + chunk) } : {}) });
    }
    feed.snapshot = false;
    for (const frame of frames) {
      const encoded = encodeSessionChannelServerMessage(frame);
      if (encoded.status !== 'ok') continue;
      if ((socket.bufferedAmount ?? 0) + encoded.json.length * 3 > 16 * 1024 * 1024) { socket.close(1013, 'Session state backlog'); return; }
      try { socket.send(encoded.json); } catch { socket.close(1011, 'Session state delivery failed'); return; }
    }
  }
  function publishAllStates() {
    for (const [socket, channel] of browserChannels) publishStates(socket, channel);
  }
  const previewOrigin = validateGatewayOrigin(options.previewOrigin || auth.origin);
  const previewAccess = createPreviewAccess({ origin: auth.origin, previewOrigin,
    authorizeBrowser: async (request, entry) => {
      const { grant } = await sessions.authenticate(request);
      return !!grant && grant.subject === entry.subject;
    },
    authorize: authorizePreview,
  });
  async function authorizePreview(entry: import('./preview-access.js').PreviewSession): Promise<boolean> {
      const { grant } = await sessions.authenticate(entry.source);
      if (!grant || grant.subject !== entry.subject) return false;
      const owned = [...tenants.values()].find(value => value.broker.ownsHost(entry.hostId, grant.subject));
      return !!owned && await activeOwner(owned) === 'active' && !!owned.broker.previews.lookup(entry.hostId, entry.previewId) && !!owned.broker.previews.bridge(entry.hostId);
    }
  const subdomainAccess = options.previewDomain ? createSubdomainPreviewAccess({ origin: auth.origin, authorize: authorizePreview, lookup: url => {
    if (!isPreviewDomain(url.origin, options.previewDomain, auth.origin)) return undefined;
    for (const tenant of tenants.values()) for (const host of tenant.broker.previews.snapshot()) {
      const matching = host.snapshot.registrations.filter(item => previewDomainOrigin(tenant.broker.previews.nameId(host.hostId, item.id), options.previewDomain!, auth.origin) === url.origin);
      const active = matching.filter(item => tenant.broker.previews.lookup(host.hostId, item.id));
      if (active.length > 1) return undefined;
      const registration = active[0] ?? matching.at(-1);
      if (registration) return { hostId: host.hostId, previewId: registration.id };
    }
    return undefined;
  } }) : undefined;
  const domainOrigin = (broker: ReturnType<typeof createHostBroker>, hostId: string, id: string) => previewDomainOrigin(broker.previews.nameId(hostId, id), options.previewDomain!, auth.origin);

  const security = createSecurityPolicy(state);
  const trustedDevices = createDeviceTrust({ origin: auth.origin, state, security, authentication, browser: sessions.browserSession,
    broker: namespace => tenants.get(namespace)?.broker, available: () => !closing && !failed && durable && accountBacked && !options.disableDeviceTrust });
  const cliAuthorizations = createCliAuthorizations();
  const recentAuthentication = (grant: HostedGrant) => options.recentAuthentication?.(grant) ?? security.recent(grant.authenticatedAt);
  const verifyControl = auth.provider === 'mainsite' ? createGatewayControlVerifier(auth, state) : undefined;
  function failClosed() {
    failed = true;
    for (const socket of browserChannels.keys()) socket.close(1013, 'Relay unavailable');
    for (const owned of tenants.values()) owned.broker.close();
    void Promise.resolve(scheduler.cancel()).catch(() => undefined);
  }
  function available() { if (closing || failed) throw new Error('Relay state is unavailable.'); state.assertAvailable(); }
  function enforceChannels() {
    for (const [socket, channel] of browserChannels) if (closing || failed || channel.expiresAt() <= Date.now()) socket.close(1008, 'Session expired');
  }
  function published() {
    enforceChannels();
    for (const [socket, channel] of browserChannels) { publishMigrations(socket, channel); publishTitles(socket, channel); publishSuccessions(socket, channel); publishStates(socket, channel); publishReads(socket, channel); publishDrafts(socket, channel); publishOutbox(socket, channel); publishGroups(socket, channel); }
    listSignals.changed();
    for (const owned of tenants.values()) owned.broker.enforceExpiry();
    void previewAccess.enforce(); void subdomainAccess?.enforce();
    if (initialized && !refreshing) queueSchedule();
  }
  function queueSchedule() {
    if (closing || failed) return;
    const due = [...browserChannels.values()].map(channel => channel.expiresAt());
    due.push(renewalAt, ...state.read().loginChallenges.map(([, value]) => value.expiresAt), ...state.read().consumedProofs.map(([, expires]) => expires * 1000));
    for (const owned of tenants.values()) {
      if (!accountBacked) due.push(owned.expiresAt);
      if (owned.authorityRefreshAt > 0) due.push(owned.authorityRefreshAt);
      if (owned.authorityUntil > Date.now()) due.push(owned.authorityUntil);
    }
    for (const session of state.read().sessions) {
      due.push(session.sessionExpiresAt);
      if (session.grant.expiresAt > Date.now()) due.push(session.grant.expiresAt);
    }
    const deadline = Math.max(Date.now() + 1, Math.min(...due));
    scheduling = scheduling.then(() => closing || failed ? undefined : scheduler.schedule(deadline, refresh)).catch(error => { failClosed(); throw error; });
    void scheduling.catch(() => undefined);
  }
  async function activeOwner(owned: Tenant, force = false): Promise<'active' | 'denied' | 'unavailable'> {
    if (!accountBacked) return 'active';
    if (!force && owned.authorityUntil > Date.now()) return 'active';
    if (owned.checking) return owned.checking;
    owned.checking = (async () => {
      const hostIds = owned.broker.visibleHosts(owned.subject).map(host => host.id);
      for (const id of hostIds) diagnostics.record(id, { event: 'authority_refresh_started', leaseRemainingMs: Math.max(0, owned.authorityUntil - Date.now()) });
      let detail: AuthorityDiagnostic | undefined;
      const result = await authentication.userStatus(owned.subject, value => { detail = value; });
      if (closing || failed) return 'unavailable' as const;
      if (result.status === 'active' && result.subject === owned.subject) { owned.authorityUntil = result.validUntil; owned.authorityDenied = false; owned.authorityConfirmedAt = Date.now(); }
      else if (result.status === 'denied' || result.status === 'active') { owned.authorityUntil = 0; owned.authorityDenied = true; owned.authorityConfirmedAt = undefined; }
      else if (!owned.authorityDenied && owned.authorityConfirmedAt !== undefined) {
        // An unreachable authority keeps the last confirmed access for a bounded grace period, in lease-sized steps.
        owned.authorityUntil = Math.max(owned.authorityUntil, Math.min(Date.now() + localAuthorityLifetimeMs, owned.authorityConfirmedAt + outageGraceMs));
      }
      // Renewal must finish before expiry. A transient outage retries within the existing lease and its grace.
      const remaining = owned.authorityUntil - Date.now();
      owned.authorityRefreshAt = Date.now() + (remaining > 0
        ? Math.max(result.status === 'active' ? 1 : 250, Math.floor(Math.min(result.status === 'active' ? 60_000 : 10_000, remaining / 2)))
        : 10_000);
      for (const id of hostIds) diagnostics.record(id, { event: 'authority_refresh_completed', ...detail,
        ...(owned.authorityDenied ? { reason: 'access_revoked' as const } : {}),
        leaseRemainingMs: Math.max(0, remaining), retryDelayMs: Math.max(0, owned.authorityRefreshAt - Date.now()) });
      if (owned.authorityUntil <= Date.now()) {
        owned.authorityUntil = 0;
        owned.broker.disconnect(owned.authorityDenied ? 1008 : 1013);
      }
      owned.broker.enforceExpiry();
      if (!refreshing) queueSchedule();
      return owned.authorityUntil > Date.now() ? 'active' as const : owned.authorityDenied ? 'denied' as const : 'unavailable' as const;
    })();
    try { return await owned.checking; } finally { owned.checking = undefined; }
  }
  function tenant(grant: Pick<HostedGrant, 'subject' | 'namespace' | 'expiresAt'>, initialState?: RemoteHostBrokerState): Tenant | undefined {
    let entry = tenants.get(grant.namespace);
    if (!entry) {
      if (tenants.size >= (options.maxTenants ?? 64)) return undefined;
      const stageBroker = (draft: HostedRelayState, broker: RemoteHostBrokerState) => {
        const previous = draft.tenants.find(value => value.namespace === grant.namespace);
        if (previous && previous.broker.hosts.length > broker.hosts.length) {
          if (previous.deviceGrants) previous.deviceGrants = previous.deviceGrants.filter(({ grant }) =>
            broker.hosts.some(host => host.id === grant.hostId && host.installationId === grant.installationId));
          // A recovery can restore the same Host and installation IDs. Drop grants in the revocation commit.
          for (const record of draft.sessions) if (record.grant.namespace === grant.namespace && record.trustedDevices) {
            record.trustedDevices = record.trustedDevices.filter(item => broker.hosts.some(host => host.id === item.hostId && host.installationId === item.installationId));
          }
        }
        if (previous) previous.broker = broker;
        else draft.tenants.push({ subject: grant.subject, namespace: grant.namespace, broker });
        projectSuccessionFavorites(draft, grant.subject, !!entry && entry.authorityUntil > Date.now());
        pruneSessionTitles(draft);
      };
      const allowance: HostBrokerOptions['successionProjectionAllowance'] = options.successionEncodingCosts ? context => {
        // Check each discrete candidate independently; no monotonicity or maximum-utilization assumption.
        const candidates = options.successionProjectionAllowance ? [options.successionProjectionAllowance(context)] : [2097152, 1048576, 524288, 262144, 65536, 1];
        let refusal: unknown;
        for (const ceiling of candidates) {
          if (!Number.isSafeInteger(ceiling) || ceiling < 1 || ceiling > 8388608) return 0;
          const broker = structuredClone(context.broker);
          broker.associations!.freezes.push({ hostId: context.hostId, receipt: { ...context.freeze, maxProjectionBytes: ceiling } });
          // A disposable candidate that shares the committed state, so accounting measures only what it changes.
          const draft = committed.produce(state.read(), draft => { stageBroker(draft, broker); stageRelayState(draft, state.read().version, true); });
          try { assertSuccessionCapacity(draft, options.successionEncodingCosts!); return ceiling; }
          catch (error) { if (!isSuccessionCapacityError(error)) throw error; refusal = error; }
        }
        throw refusal;
      } : undefined;
      const broker = createHostBroker({ origin: auth.origin, publicUrl: auth.origin, keyLifetimeMs: options.keyLifetimeMs, ...options.hostLiveness, ...(options.brokerScheduler ? { scheduler: options.brokerScheduler } : {}), ...(options.controllerReleases ? { controllerReleases: options.controllerReleases } : {}),
        ownerSubject: grant.subject, durable, accountBacked, initialState, diagnostics, teamRegistration: options.teamRegistration, updateRecoveryKey: options.updateRecoveryKey, gatewaySetup: auth.provider === 'mainsite',
        attachments: attachmentStores.get(grant.namespace) ?? (() => { const store = options.attachments?.(grant.namespace) ?? new PortableAttachmentStore(memoryAttachmentStorage()); attachmentStores.set(grant.namespace, store); return store; })(),
        assistantGroups: () => windows.list({ subject: grant.subject }).groups,
        // A bot another bot created joins its chief's group: a view of its session, and its details.
        placeBot: async (groupId, view, details) => {
          const principal = { subject: grant.subject }, current = windows.inspect(principal, groupId);
          const outcome = await windows.mutate(principal, groupId, { operationId: randomUUID(), issuedAt: Date.now(), baseRevision: current.window.revision,
            operation: { type: 'batch', operations: [{ type: 'view.create', view: createWindowView(view.id, view.binding, 'primary') }, { type: 'bot.update', viewId: view.id, details }] } });
          if (outcome.result.status !== 'committed') throw new Error(outcome.result.message ?? 'The bot could not join its group.');
        },
        alertChain: (session, identity) => push.remind(grant.subject, session, identity),
        setMission: async (groupId, viewId, change) => {
          const principal = { subject: grant.subject }, current = windows.inspect(principal, groupId);
          const { guidance: was, ...details } = current.bots?.members[viewId] ?? {};
          const guidance = change.guidance === null ? undefined : change.guidance ?? was;
          const outcome = await windows.mutate(principal, groupId, { operationId: randomUUID(), issuedAt: Date.now(), baseRevision: current.window.revision,
            operation: { type: 'bot.update', viewId, details: { ...details, ...(change.mission !== undefined ? { mission: change.mission } : {}), ...(guidance ? { guidance } : {}) } } });
          if (outcome.result.status !== 'committed') throw new Error(outcome.result.message ?? 'The mission could not be recorded.');
        },
        setMemory: async (groupId, viewId, memory) => {
          const principal = { subject: grant.subject }, current = windows.inspect(principal, groupId);
          const { memory: _was, ...details } = current.bots?.members[viewId] ?? {};
          const outcome = await windows.mutate(principal, groupId, { operationId: randomUUID(), issuedAt: Date.now(), baseRevision: current.window.revision,
            operation: { type: 'bot.update', viewId, details: { ...details, ...(memory.length ? { memory } : {}) } } });
          if (outcome.result.status !== 'committed') throw new Error(outcome.result.message ?? 'The memory could not be recorded.');
        },
        // A bot that moved to another Host: its view shows its new main session.
        rebindBot: (botId, binding) => windows.moveBotSession({ subject: grant.subject }, botId, binding),
        setChief: (botId, chief) => windows.setBotChief({ subject: grant.subject }, botId, chief),
        setPrimary: (botId, primary) => windows.setBotPrimary({ subject: grant.subject }, botId, primary),
        outbox: { hostCall: (hostId, call) => sessionOutbox.hostCall(hostId, call) },
        ...(journalService ? { journalService } : {}),
        ...(options.successionEnrollment ? { successionEnrollment: { version: 1, origin: auth.origin, issuer: auth.issuer, namespace: grant.namespace, ownerSubject: grant.subject } as const, successionProjectionAllowance: allowance } : {}),
        userStreamCount, ...(stateRoom ? { stateRoom } : {}),
        onSessionStates: () => { publishAllStates(); push.observe(); },
        onStateChange: async broker => { await state.mutate(draft => {
          stageBroker(draft, broker);
        }); await scheduling; },
        onPairing(_key, expiresAt) { const owned = tenants.get(grant.namespace); if (owned) owned.expiresAt = Math.max(owned.expiresAt, expiresAt); },
      });
      entry = { subject: grant.subject, namespace: grant.namespace, authorityUntil: 0, authorityRefreshAt: 0, authorityDenied: false, broker, expiresAt: grant.expiresAt };
      tenants.set(grant.namespace, entry);
    }
    entry.expiresAt = Math.max(entry.expiresAt, grant.expiresAt);
    return entry;
  }
  for (const item of state.read().tenants) {
    if (!tenant({ subject: item.subject, namespace: item.namespace, expiresAt: Number.MAX_SAFE_INTEGER }, item.broker)) throw new Error('Stored Relay tenants exceed configured capacity.');
  }
  initialized = true; queueSchedule();
  function browserState(grant: HostedGrant) { return { user: { id: grant.subject, ...(grant.profile ?? {}) }, basePath: `/u/${grant.namespace}/`, expiresAt: grant.expiresAt,
    ...(authentication.persistent(grant) ? { refreshAfterMs: Math.max(250, Math.min(60_000, (grant.expiresAt - Date.now()) / 2)) } : {}), loginUrl: auth.provider === 'google' ? '/auth/login' : `${auth.issuer}/agent-remote`, auth: hostedAuthMetadata(auth) }; }
  async function authorize(request: Request, refresh = false): Promise<HostedGrant | Response> {
    const result = await sessions.authenticate(request, refresh);
    if (!result.grant) return json(result.unavailable ? 503 : 401, { error: 'Sign in to continue.', loginUrl: '/auth/login', auth: hostedAuthMetadata(auth) });
    return result.grant;
  }
  const originAllowed = (request: Request) => request.headers.get('origin') === auth.origin;
  // The settings that decide what a session may do without asking: each provider's name for them.
  const permissionSetting = (id: unknown) => typeof id === 'string' && (['approval', 'sandbox', 'permissions', 'tool_approval_mode'].includes(id) || id.startsWith('permission:'));
  function context(request: Request, grant: HostedGrant): BrokerRequestContext {
    return { principalSubject: () => grant.subject, authorizeMessage: raw => {
      try { const message = JSON.parse(raw); return message.type !== 'set_session_setting' || !permissionSetting(message.payload?.settingId) || recentAuthentication(grant); } catch { return true; }
    }, authorize: () => !closing && !failed && sessions.expiresAt(request, grant) > Date.now(),
      validateMutation: () => ({ status: 'allowed' }), connectionExpiresAt: () => failed || closing ? 0 : sessions.expiresAt(request, grant) };
  }
  function relativeRequest(request: Request, prefix: string): Request {
    const url = new URL(request.url); url.pathname = '/' + url.pathname.slice(prefix.length);
    return new Request(url, request);
  }
  function routeTenant(path: string, subject: string): Tenant | undefined {
    const host = /^\/v1\/remote\/hosts\/([^/]+)/.exec(path);
    if (host) return [...tenants.values()].find(value => value.broker.canAccessHost(host[1]!, subject));
    const session = /^\/v1\/sessions\/([^/]+)/.exec(path);
    if (session) return [...tenants.values()].find(value => value.broker.canAccessSession(session[1]!, subject));
    return undefined;
  }
  async function withHostKey<T>(hostId: string, operation: () => Promise<T>): Promise<T> {
    const previous = hostKeyOperations.get(hostId) ?? Promise.resolve();
    const pending = previous.catch(() => undefined).then(operation);
    hostKeyOperations.set(hostId, pending);
    try { return await pending; }
    finally { if (hostKeyOperations.get(hostId) === pending) hostKeyOperations.delete(hostId); }
  }
  async function bootstrapHost(request: Request, url: URL): Promise<Response> {
    if (request.method !== 'POST') return json(405, { error: 'Method is not allowed.' });
    if (request.headers.has('origin') || request.headers.has('cookie')) return json(403, { error: 'Device authentication is required.' });
    if (url.search) return json(400, { error: 'No bootstrap parameters are accepted.' });
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return json(415, { error: 'JSON is required.' });
    const bearer = /^Bearer ([^\s]{1,256})$/i.exec(request.headers.get('authorization') ?? '')?.[1];
    const owned = bearer && [...tenants.values()].find(value => value.broker.authenticateDevice(bearer));
    const device = owned && owned.broker.authenticateDevice(bearer!);
    if (!owned || !device) return json(401, { error: 'Device credential is unavailable.' });
    if (device.pairingPurpose !== 'gateway-setup') return json(403, { code: 'gateway_setup_not_authorized', error: 'This Host was paired to join only. Gateway setup was not authorized.' });
    if (!security.allow('bootstrap:' + device.hostId, 30, 60_000)) return json(429, { error: 'Too many bootstrap requests.' });
    await validateBootstrapBody(request);
    return withHostKey(device.hostId, async () => {
      if (request.signal.aborted || !device.current()) return json(401, { error: 'Device credential is unavailable.' });
      const authority = await queryGatewayAuthority(auth, 'user-status', { subject: owned.subject });
      if (authority.status !== 'active' || authority.subject !== owned.subject) {
        return json(authority.status === 'unavailable' ? 503 : 403, { error: 'Host owner access could not be verified.' });
      }
      if (!device.current() || !await owned.broker.markGatewayKeyRequested(bearer!)) return json(401, { error: 'Device credential is unavailable.' });
      const result = await provisionGatewayHostKey(auth, { subject: owned.subject, hostId: device.hostId, hostName: device.hostName });
      if (!device.current()) return json(401, { error: 'Device credential is unavailable.' });
      return result.status === 'active' ? json(200, result.credentials)
        : json(result.status === 'denied' ? 403 : 503, { error: 'Host bootstrap could not be completed.' });
    });
  }
  async function completeSignIn(grant: HostedGrant, request: Request, pending: { returnPath?: string; hostId?: string; google?: { browserId?: string } }, redirect: boolean, owned: Tenant): Promise<Response> {
    const exchange = await sessions.exchange(grant, request, pending.google?.browserId);
    if (exchange.status !== 'active') return redirect ? authenticationFailure(auth.origin, exchange.status, pending.returnPath, request.headers.get('accept-language'))
      : json(exchange.status === 'unavailable' ? 503 : exchange.status === 'capacity' ? 429 : 401, { error: 'Sign-in access could not be renewed.' });
    if (authentication.persistent(grant)) {
      owned.authorityUntil = exchange.grant.expiresAt; owned.authorityDenied = false; owned.authorityConfirmedAt = Date.now();
      owned.authorityRefreshAt = Date.now() + Math.max(1, Math.floor(Math.min(60_000, (owned.authorityUntil - Date.now()) / 2)));
    }
    await security.record(grant.subject, 'signed_in', 'allowed');
    const response = redirect ? new Response(null, { status: 303, headers: { location: pending.returnPath ?? '/' } })
      : json(200, { ...browserState(exchange.grant), ...(pending.returnPath ? { returnPath: pending.returnPath } : {}), ...(pending.hostId ? { hostId: pending.hostId } : {}) });
    response.headers.append('set-cookie', `${gatewayCookieName(auth.origin, 'session', auth.cookiePrefix)}=${exchange.token}; ${cookieFlags}; Max-Age=${Math.max(0, Math.floor((exchange.expiresAt - Date.now()) / 1000))}`);
    if (exchange.browserCookie) response.headers.append('set-cookie', `${gatewayCookieName(auth.origin, 'browser', auth.cookiePrefix)}=${exchange.browserCookie}; ${cookieFlags}; Max-Age=31536000`);
    response.headers.append('set-cookie', `${gatewayCookieName(auth.origin, 'login', auth.cookiePrefix)}=; ${cookieFlags}; Max-Age=0`);
    return response;
  }
  /**
   * A webhook call: public, owned by the routine's secret and not by a sign-in. It takes a small JSON or plain text body, answers 404 for any address
   * that is not a routine's (so addresses cannot be probed), and limits calls by caller and by address.
   */
  async function handleHook(request: Request, namespace: string, token: string): Promise<Response> {
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });
    if (!security.allow('hook-caller:' + (options.clientAddress?.(request) ?? 'unknown'), 120, 60_000) || !security.allow('hook:global', 3000, 60_000)) return json(429, { error: 'Too many webhook calls.' });
    const type = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
    if (type !== undefined && type !== 'application/json' && type !== 'text/plain') return json(415, { error: 'Send JSON or plain text.' });
    // A GitHub delivery may be larger: the routine reduces it to a few fields, and refuses a large body from any other sender itself.
    const github = request.headers.get('x-github-event') ?? undefined, limit = github ? HOOK_GITHUB_BODY_LIMIT : HOOK_BODY_LIMIT;
    if (Number(request.headers.get('content-length') ?? 0) > limit) return json(413, { error: 'The body is too large.' });
    const body = await request.text();
    if (Buffer.byteLength(body) > limit) return json(413, { error: 'The body is too large.' });
    const owned = tenants.get(namespace);
    if (!owned || await activeOwner(owned) !== 'active') return json(404, { error: 'No such webhook.' });
    // An address is limited by its own count, so one noisy sender cannot spend the account's routines.
    if (!security.allow('hook:' + token.split('.')[0], HOOK_CALLS_PER_HOUR, 3_600_000)) return json(429, { error: 'Too many calls to this webhook.' });
    const header = (name: string) => request.headers.get(name) ?? undefined;
    const result = await owned.broker.fireHook(token, body, { ...(github ? { github } : {}), ...(header('x-hub-signature-256') ? { hubSignature: header('x-hub-signature-256')! } : {}),
      ...(header('x-arc-signature') ? { signature: header('x-arc-signature')! } : {}), ...(header('x-arc-timestamp') ? { timestamp: header('x-arc-timestamp')! } : {}) }).catch(() => undefined);
    if (!result || result.status === 'unknown') return json(404, { error: 'No such webhook.' });
    if (result.status === 'unsigned') return json(401, { error: 'The signature does not match.' });
    if (result.status === 'too_large') return json(413, { error: 'The body is too large.' });
    if (result.status !== 'accepted') return json(404, { error: 'No such webhook.' });
    return json(202, { accepted: result.queued, ...(result.reason ? { reason: result.reason } : {}) });
  }
  async function handle(request: Request): Promise<Response | undefined> {
    const url = new URL(request.url);
    if (isPreviewRequest(url)) return handlePreview(request);
    if (url.origin !== auth.origin) return json(403, { error: 'Origin is not allowed.' });
    if (auth.provider === 'google' && ['/v1/remote/host/bootstrap', '/gateway/control', '/auth/session'].includes(url.pathname)) return json(404, { error: 'This authentication capability is unavailable.' });
    const hook = /^\/hooks\/([A-Za-z0-9_-]{1,64})\/([0-9a-f]{12}\.[A-Za-z0-9_-]{43})$/.exec(url.pathname);
    if (hook) return handleHook(request, hook[1]!, hook[2]!);
    if (url.pathname === '/auth/trusted-devices' || url.pathname.startsWith('/auth/trusted-devices/')) {
      if (url.pathname !== '/auth/trusted-devices/redeem') {
        const grant = await authorize(request);
        if (grant instanceof Response) return grant;
      }
      return trustedDevices(request);
    }
    if (url.pathname === '/v1/remote/host/bootstrap') return bootstrapHost(request, url);
    if (url.pathname === '/_arc/preview-authorize' && subdomainAccess) {
      if (request.method !== 'POST' || !originAllowed(request)) return json(403, {});
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return json(415, { error: 'JSON is required.' });
      const granted = await authorize(request); if (granted instanceof Response) return granted;
      if (!security.allow('preview-entry:' + granted.subject, 60, 60_000)) return json(429, { error: 'Too many preview entry requests.' });
      const body = await readJson(request);
      const id = typeof body?.challenge === 'string' ? body.challenge : '';
      const code = await subdomainAccess.approve(id, request, granted.subject);
      return code ? json(200, { code }) : json(403, { error: 'Tunnel login challenge expired or access was denied.' });
    }
    if (url.pathname === '/' && url.searchParams.has('preview')) {
      if (request.method !== 'GET') return new Response(null, { status: 405, headers: { allow: 'GET', 'cache-control': 'no-store' } });
      let location: ReturnType<typeof readControllerLocation>;
      try { location = readControllerLocation(url.searchParams); } catch { return json(400, { error: 'Invalid tunnel link.' }); }
      const { grant, unavailable } = await sessions.authenticate(request);
      if (!grant) return unavailable ? json(503, { error: 'Sign-in verification is temporarily unavailable.' })
        : new Response(null, { status: 303, headers: { location: '/auth/login' + controllerPath(location).slice(1), 'cache-control': 'no-store' } });
      const owned = [...tenants.values()].find(value => value.broker.ownsHost(location.hostId!, grant.subject));
      if (!owned) return json(403, { error: 'This account does not own the requested tunnel.' });
      const authority = await activeOwner(owned);
      if (authority !== 'active') return json(authority === 'denied' ? 403 : 503, { error: 'Tunnel access could not be verified.' });
      if (!owned.broker.previews.lookup(location.hostId!, location.previewId!) || !owned.broker.previews.bridge(location.hostId!)) return json(410, { error: 'This tunnel is offline, expired, or unregistered. Open it again from Agent Remote.' });
      let entryUrl: string;
      if (subdomainAccess) {
        if (!location.previewChallenge) return new Response(null, { status: 303, headers: { 'cache-control': 'no-store', location: domainOrigin(owned.broker, location.hostId!, location.previewId!) + '/_arc/start?path=' + encodeURIComponent(location.previewPath!) } });
        const code = await subdomainAccess.approve(location.previewChallenge, request, grant.subject);
        const destination = code && subdomainAccess.entryUrl(location.previewChallenge, code);
        if (!destination) return json(403, { error: 'Tunnel login challenge expired or access was denied. Open the tunnel again.' });
        entryUrl = destination;
      } else entryUrl = previewAccess.issue({ source: request, subject: grant.subject, hostId: location.hostId!, previewId: location.previewId!, path: location.previewPath! });
      return new Response(null, { status: 303, headers: { location: entryUrl, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
    }
    if (url.pathname === '/health' && request.method === 'GET') return json(200, { status: 'ok', service: 'agent-remote-gateway-relay' });
    if (url.pathname === '/gateway/control') {
      const control = await verifyControl!(request);
      if (control.operation === 'hosts') return json(200, { hosts: [...tenants.values()].flatMap(value => value.broker.visibleHosts(control.subject)) });
      const target = [...tenants.values()].find(value => value.broker.hasHost(control.hostId!));
      if (!target) return json(404, { error: 'Host is unavailable.' });
      const result = await target.broker.manageShares(control.subject, control.hostId!, control.operation, control.targetSubject, control.targetLabel, control.sessionLimit);
      if (control.operation !== 'shares') await security.record(control.subject, control.operation === 'share' ? 'host_shared' : 'share_revoked', 'allowed', control.hostId);
      return json(200, result);
    }
    if (url.pathname === '/auth/login' && request.method === 'GET') {
      if (!security.allow('login:' + (options.clientAddress?.(request) ?? 'unknown'), 30, 60_000) || !security.allow('login:global', 300, 60_000)) return json(429, {error:'Too many sign-in attempts. Try again shortly.'});
      const reauthenticate = url.searchParams.get('reauthenticate');
      if (reauthenticate !== null && reauthenticate !== '1') return json(400, {error:'Invalid authentication request.'});
      let returnPath: string;
      try { returnPath = controllerPath(readControllerLocation(url.searchParams)); }
      catch { return json(400, { error: 'Invalid session link.' }); }
      const hostId = url.searchParams.get('host') ?? undefined;
      if (googleLogin) return googleLogin.begin(request, returnPath, hostId, reauthenticate === '1');
      const verifier = randomBytes(32).toString('base64url');
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      const added = await state.mutate(draft => {
        draft.loginChallenges = draft.loginChallenges.filter(([, value]) => value.expiresAt > Date.now());
        if (draft.loginChallenges.length >= 4096) return false;
        draft.loginChallenges.push([challenge, { expiresAt: Date.now() + 300_000, returnPath, ...(hostId ? { hostId } : {}) }]); return true;
      });
      if (!added) return json(429, { error: 'Too many pending sign-ins.' });
      return new Response(null, { status: 303, headers: {
        'set-cookie': `${gatewayCookieName(auth.origin, 'login', auth.cookiePrefix)}=${verifier}; ${cookieFlags}; Max-Age=300`,
        location: `${auth.issuer}/agent-remote?challenge=${challenge}${hostId ? '&host=' + encodeURIComponent(hostId) : ''}${reauthenticate ? '&reauthenticate=1' : ''}`,
      } });
    }
    if (url.pathname === '/auth/session' && request.method === 'POST') {
      if (!originAllowed(request)) return json(403, { error: 'Origin is not allowed.' });
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return json(415, { error: 'JSON is required.' });
      const body = await readJson(request); const grant = verifyGatewayGrant(body?.ticket, auth);
      if (!grant) return json(401, { error: 'Gateway grant is invalid or expired.' });
      const verifier = readGatewayCookie(request, gatewayCookieName(auth.origin, 'login', auth.cookiePrefix));
      const challenge = verifier && /^[A-Za-z0-9_-]{43}$/.test(verifier) ? createHash('sha256').update(verifier).digest('base64url') : undefined;
      if (!challenge || challenge !== grant.nonce) return json(401, { error: 'Start sign-in from this browser before opening the gateway.' });
      const owned = tenant(grant); if (!owned) return json(429, { error: 'Relay tenant capacity reached.' });
      const pending = await state.mutate(draft => {
        const entry = draft.loginChallenges.find(([key, value]) => key === challenge && value.expiresAt > Date.now());
        if (!entry) return undefined;
        draft.loginChallenges = draft.loginChallenges.filter(([key]) => key !== challenge); return entry[1];
      });
      if (!pending) return json(401, { error: 'Start sign-in from this browser before opening the gateway.' });
      return completeSignIn(grant, request, pending, false, owned);
    }
    if (googleLogin && url.pathname === '/auth/callback' && request.method === 'GET') {
      const result = await googleLogin.callback(request);
      if (result.status !== 'active') return authenticationFailure(auth.origin, result.status, result.returnPath, request.headers.get('accept-language'));
      const owned = tenant(result.grant); if (!owned) return authenticationFailure(auth.origin, 'capacity', result.pending.returnPath, request.headers.get('accept-language'));
      return completeSignIn(result.grant, request, result.pending, true, owned);
    }
    if (url.pathname === '/auth/status' && request.method === 'GET') {
      const grant = await authorize(request); if (grant instanceof Response) return grant;
      const response = json(200, browserState(grant));
      const browser = await sessions.browserCookie(request);
      if (browser) response.headers.append('set-cookie', `${gatewayCookieName(auth.origin, 'browser', auth.cookiePrefix)}=${browser}; ${cookieFlags}; Max-Age=31536000`);
      return response;
    }
    if (['/auth/refresh', '/auth/logout'].includes(url.pathname) && request.method === 'POST') {
      if (!originAllowed(request)) return json(403, {error:'Origin is not allowed.'});
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return json(415, {error:'JSON is required.'});
      const body = await readJson(request);
      if (!body || Object.keys(body).length) return json(400, {error:'No parameters are accepted.'});
      const credential = readGatewayCookie(request, gatewayCookieName(auth.origin, 'session', auth.cookiePrefix)) ?? '';
      if (!security.allow(url.pathname + ':' + hash(credential), 30, 60_000) || !security.allow(url.pathname + ':global', 600, 60_000)) return json(429, {error:'Too many authentication requests.'});
    }
    if (url.pathname === '/auth/refresh' && request.method === 'POST') {
      if (!originAllowed(request)) return json(403, { error: 'Origin is not allowed.' });
      const grant = await authorize(request, true); if (grant instanceof Response) return grant;
      const response = json(200, browserState(grant));
      const browser = await sessions.browserCookie(request);
      if (browser) response.headers.append('set-cookie', `${gatewayCookieName(auth.origin, 'browser', auth.cookiePrefix)}=${browser}; ${cookieFlags}; Max-Age=31536000`);
      return response;
    }
    if (url.pathname === '/auth/logout' && request.method === 'POST') {
      if (!originAllowed(request)) return json(403, { error: 'Origin is not allowed.' });
      const current = await sessions.authenticate(request);
      const device = sessions.device(request);
      await sessions.logout(request);
      // A device that signs out gets no more reminders of the account.
      if (current.grant && device) await push.forgetDevices(current.grant.subject, [device]);
      if (current.grant) await security.record(current.grant.subject, 'signed_out', 'allowed');
      const response = json(200, { ok: true });
      response.headers.set('set-cookie', `${gatewayCookieName(auth.origin, 'session', auth.cookiePrefix)}=; ${cookieFlags}; Max-Age=0`); return response;
    }
    if (['/auth/sessions', '/auth/sessions/revoke', '/auth/sessions/revoke-all', '/auth/audit'].includes(url.pathname)) {
      const grant = await authorize(request); if (grant instanceof Response) return grant;
      if (request.headers.has('origin') && !originAllowed(request)) return json(403, {error:'Origin is not allowed.'});
      if (request.method === 'GET' && url.pathname === '/auth/sessions') {
        const browser = await sessions.browserCookie(request);
        const response = json(200, { ...(durable && !options.disableDeviceTrust && sessions.browserSession(request) ? { trustedDevices: true } : {}), sessions: sessions.list(grant.subject, request), authenticatedAt: grant.authenticatedAt ?? null, recentAuthentication: recentAuthentication(grant) });
        if (browser) response.headers.append('set-cookie', `${gatewayCookieName(auth.origin, 'browser', auth.cookiePrefix)}=${browser}; ${cookieFlags}; Max-Age=31536000`);
        return response;
      }
      if (request.method === 'GET' && url.pathname === '/auth/audit') return json(200, {events:security.events(grant.subject)});
      if (request.method !== 'POST' || !originAllowed(request)) return json(403, {error:'Same-origin POST is required.'});
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return json(415, {error:'JSON is required.'});
      if (!security.allow('security:' + grant.subject, 30, 60_000)) return json(429, {error:'Too many security requests.'});
      const body = await readJson(request);
      let current = false;
      if (url.pathname === '/auth/sessions/revoke') {
        if (!body || Object.keys(body).length !== 1 || typeof body.id !== 'string' || body.id.length > 128) return json(400, {error:'A browser session ID is required.'});
        const result = await sessions.revoke(grant.subject, body.id, request);
        if (!result.found) return json(404, {error:'Browser session is unavailable.'});
        current = result.current;
        if (result.device) await push.forgetDevices(grant.subject, [result.device]);
        await security.record(grant.subject, 'session_revoked', 'allowed');
      } else if (url.pathname === '/auth/sessions/revoke-all') {
        if (!body || Object.keys(body).length) return json(400, {error:'No parameters are accepted.'});
        await sessions.revokeAll(grant.subject); current = true;
        await push.forgetDevices(grant.subject);
        await security.record(grant.subject, 'all_sessions_revoked', 'allowed');
      } else return json(405, {error:'Method is not allowed.'});
      const response = json(200, {ok:true,current});
      if (current) response.headers.set('set-cookie', `${gatewayCookieName(auth.origin, 'session', auth.cookiePrefix)}=; ${cookieFlags}; Max-Age=0`);
      return response;
    }
    // Command line sign-in: a code the signed-in user approves in this browser gives the command line its own session.
    if (url.pathname === '/auth/cli/start' && request.method === 'POST') {
      if (!security.allow('cli-start:' + (options.clientAddress?.(request) ?? 'unknown'), 10, 60_000) || !security.allow('cli-start:global', 120, 60_000)) return json(429, { error: 'Too many command line sign-ins. Try again shortly.' });
      const body = await readJson(request);
      const label = typeof body?.label === 'string' && body.label.trim() && body.label.length <= 100 ? `Command line · ${body.label.trim()}` : 'Command line';
      const started = cliAuthorizations.start(label);
      if (!started) return json(429, { error: 'Too many pending command line sign-ins.' });
      return json(200, { ...started, verificationUrl: `${auth.origin}/auth/cli?code=${started.userCode}` });
    }
    if (url.pathname === '/auth/cli/token' && request.method === 'POST') {
      const body = await readJson(request);
      if (typeof body?.deviceCode !== 'string' || !body.deviceCode || body.deviceCode.length > 128) return json(400, { error: 'A sign-in code is required.' });
      if (!security.allow('cli-token:' + hash(body.deviceCode), 120, 60_000)) return json(429, { error: 'Ask less often.' });
      const claimed = cliAuthorizations.claim(body.deviceCode);
      return claimed.status === 'approved' ? json(200, { status: 'approved', ...claimed.approval })
        : json(claimed.status === 'pending' ? 202 : claimed.status === 'denied' ? 403 : 410, { status: claimed.status });
    }
    if (url.pathname === '/auth/cli' && request.method === 'GET') {
      const code = url.searchParams.get('code') ?? '';
      const described = /^[A-Z]{8}$/.test(code) ? cliAuthorizations.describe(code) : undefined;
      if (!described || described.status !== 'pending') return cliApprovalPage(auth.origin, { state: 'unavailable' }, request.headers.get('accept-language'));
      const signedIn = await sessions.authenticate(request);
      if (!signedIn.grant) return cliApprovalPage(auth.origin, { state: 'signin' }, request.headers.get('accept-language'));
      if (accountBacked && !recentAuthentication(signedIn.grant)) return cliApprovalPage(auth.origin, { state: 'reauthenticate' }, request.headers.get('accept-language'));
      return cliApprovalPage(auth.origin, { state: 'approve', userCode: code, label: described.label }, request.headers.get('accept-language'));
    }
    if (url.pathname === '/auth/cli' && request.method === 'POST') {
      if (!originAllowed(request)) return json(403, { error: 'Origin is not allowed.' });
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return json(415, { error: 'JSON is required.' });
      const grant = await authorize(request); if (grant instanceof Response) return grant;
      const body = await readJson(request);
      if (typeof body?.code !== 'string' || (body.decision !== 'approve' && body.decision !== 'deny')) return json(400, { error: 'A code and a decision are required.' });
      if (body.decision === 'approve' && accountBacked && !recentAuthentication(grant)) return json(403, { code: 'reauthentication_required', error: 'Sign in again before allowing command line access.' });
      const status = await cliAuthorizations.decide(body.code, body.decision, async label => {
        const session = await sessions.clone(request, label);
        return session && { ...session, basePath: browserState(grant).basePath, cookieName: gatewayCookieName(auth.origin, 'session', auth.cookiePrefix) };
      });
      if (status === 'approved' || status === 'denied') {
        await security.record(grant.subject, status === 'approved' ? 'cli_access_allowed' : 'cli_access_refused', 'allowed');
        return json(200, { status });
      }
      return json(status === 'failed' ? 409 : 410, { error: status === 'failed' ? 'Command line access needs a saved browser session. Sign in again.' : 'This sign-in expired or was already answered.' });
    }
    if (url.pathname === '/auth/callback' && request.method === 'GET') return authenticationCallback(auth.origin, request.headers.get('accept-language'));
    if (request.method === 'GET' && !url.pathname.startsWith('/v1/') && !url.pathname.startsWith('/u/') && !url.pathname.startsWith('/auth/')) return undefined;
    const grant = await authorize(request); if (grant instanceof Response) return grant;
    if (request.headers.has('origin') && !originAllowed(request)) return json(403, { error: 'Origin is not allowed.' });
    if (request.method !== 'GET') {
      if (!originAllowed(request)) return json(403, { error: 'Origin is required.' });
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return json(415, { error: 'JSON is required.' });
    }
    const prefix = browserState(grant).basePath;
    if (!url.pathname.startsWith(prefix)) return json(403, { error: 'User namespace is not accessible.' });
    const owned = tenant(grant); if (!owned) return json(429, { error: 'Relay tenant capacity reached.' });
    const relative = relativeRequest(request, prefix); const path = new URL(relative.url).pathname;
    if (path === '/v1/remote/hosts' && request.method === 'GET') return json(200, { hosts: [...tenants.values()].flatMap(value => value.broker.visibleHosts(grant.subject)) });
    if (request.method !== 'GET') {
      // Drafts and read positions follow typing and reading: they have a budget of their own and never use up the one for control requests.
      const ambient = request.method === 'POST' && (path === '/v1/session-drafts' || path === '/v1/session-reads');
      if (!security.allow((ambient ? 'ambient:' : 'mutation:') + grant.subject, ambient ? 240 : 60, 60_000)) return json(429, {error:'Too many control requests.'});
      // Choosing the program a Host runs for a coding agent decides what code the Host executes for the owner, so it asks for a recent sign-in as well.
      const sensitive = path.startsWith('/v1/remote/pairings') || /\/rotate$/.test(path) || /^\/v1\/remote\/hosts\/[^/]+\/provider-executable$/.test(path);
      if (sensitive && accountBacked && !recentAuthentication(grant)) {
        await security.record(grant.subject, 'recent_authentication_required', 'denied');
        return json(403, {code:'reauthentication_required',error:'Sign in again before managing device credentials.',loginUrl:'/auth/login?reauthenticate=1'});
      }
      if (path === '/v1/remote/pairings' && request.method === 'POST' && !security.allow('pair:' + grant.subject, 5, 60_000)) return json(429, {error:'Too many pairing invitations.'});
    }
    if (/^\/v1\/windows(?:\/|$)/.test(path)) return handleWindowRequest(windows, relative, { subject: grant.subject, authorize: () => !closing && !failed && sessions.expiresAt(request, grant) > Date.now() }, windowChangesWaitMs);
    if (path === '/v1/session-relations/reset') {
      if (request.method !== 'POST') return json(405,{error:'Method is not allowed.'});
      const input = await readJson(request);
      const target = [...tenants.values()].find(value => typeof input?.hostId === 'string' && value.broker.hasHost(input.hostId));
      if (!target) return json(403,{error:'Session access is unavailable.'});
      const result = await target.broker.resetSessionRelationChange(grant.subject,input);
      return json(200,{...result,relations:[...tenants.values()].flatMap(value=>value.broker.sessionRelations(grant.subject))});
    }
    if (path === '/v1/session-relations/status' || path === '/v1/session-relations/reconcile') {
      if (request.method !== (path.endsWith('/status') ? 'GET' : 'POST')) return json(405, { error: 'Method is not allowed.' });
      const input = request.method === 'GET' ? Object.fromEntries(new URL(request.url).searchParams) : await readJson(request);
      if (!input || typeof input.hostId !== 'string' || typeof input.operationId !== 'string' || Object.keys(input).some(key => !['hostId','operationId'].includes(key))) return json(400,{error:'A relation operation selection is required.'});
      const target=[...tenants.values()].find(value=>value.broker.hasHost(input.hostId as string));
      if (!target) return json(403,{error:'Session access is unavailable.'});
      const selection={hostId:input.hostId,operationId:input.operationId};
      const result=path.endsWith('/status')?target.broker.sessionRelationChangeStatus(grant.subject,selection):await target.broker.reconcileSessionRelationChange(grant.subject,selection);
      return json(200,{...result,relations:[...tenants.values()].flatMap(value=>value.broker.sessionRelations(grant.subject))});
    }
    if (path === '/v1/session-relations') {
      const list = () => [...tenants.values()].flatMap(value => value.broker.sessionRelations(grant.subject));
      if (request.method === 'GET') return json(200, { relations: list() });
      if (!['POST', 'PATCH'].includes(request.method)) return json(405, { error: 'Method is not allowed.' });
      try {
        const input = await readJson(request);
        if (!input) return json(400, { error: 'A session relation is required.' });
        const target = [...tenants.values()].find(value => typeof input.hostId === 'string' && value.broker.hasHost(input.hostId));
        if (!target) return json(403, { error: 'Session access is unavailable.' });
        const result=request.method==='PATCH'?await target.broker.updateSessionRelation(grant.subject,input):await target.broker.importSessionRelation(grant.subject,input);
        return json(200,{relations:list(),...(result??{})});
      } catch (error) {
        if (error instanceof SharingError) return json(error.status, { code: error.code, error: error.message,
          ...(request.method === 'PATCH' && error.status === 409 ? { relations: list() } : {}) });
        throw error;
      }
    }
    if (path === '/v1/session-successions' || path === '/v1/session-successions/operation' || path === '/v1/session-successions/current') {
      if (request.method !== 'GET') return json(405, { error: 'Method is not allowed.' });
      const query = new URL(relative.url).searchParams;
      const keys = path.endsWith('/operation') ? ['roleId', 'operationId'] : path.endsWith('/current') ? ['roleId'] : ['roleId', 'afterRevision', 'limit', 'cursor'];
      if ([...query.keys()].some(key => !keys.includes(key) || query.getAll(key).length !== 1)) return json(400, { error: 'Invalid succession replay selection.' });
      const roleId = query.get('roleId') ?? undefined;
      if ((path !== '/v1/session-successions' || query.has('afterRevision')) && !roleId || roleId !== undefined && (!roleId || roleId.length > 512)) return json(400, { error: 'Invalid succession replay selection.' });
      const authority = await activeOwner(owned);
      if (authority !== 'active') return json(authority === 'denied' ? 403 : 503, { error: 'Succession access is unavailable.' });
      if (closing || failed || sessions.expiresAt(request, grant) <= Date.now() || owned.subject !== grant.subject || accountBacked && owned.authorityUntil <= Date.now()) return json(403, { error: 'Succession access is unavailable.' });
      try {
        if (path.endsWith('/operation')) {
          const operationId = query.get('operationId');
          if (!operationId || operationId.length > 512) return json(400, { error: 'Invalid succession replay selection.' });
          return json(200, successions.operation(grant.subject, roleId!, operationId));
        }
        if (path.endsWith('/current')) return json(200, successions.current(grant.subject, roleId!));
        const counter = (name: string) => { const value = query.get(name); if (value === null) return undefined; return /^(0|[1-9][0-9]*)$/.test(value) ? Number(value) : NaN; };
        return json(200, successions.list(grant.subject, { roleId, afterRevision: counter('afterRevision'), limit: counter('limit'), cursor: query.get('cursor') ?? undefined }));
      } catch (error) { if (error instanceof StarError) return json(error.status, { code: error.code, error: error.message }); throw error; }
    }
    if (path === '/v1/session-migrations' && request.method === 'GET') return json(200, { migrations: migrations.list(grant.subject) });
    if (path === '/v1/session-reads') {
      try {
        if (request.method === 'GET') return json(200, sessionReads.read(grant.subject));
        if (request.method === 'POST') return json(200, await sessionReads.mark(grant.subject, await readJson(request)));
        return json(405, { error: 'Method is not allowed.' });
      } catch (error) {
        if (error instanceof SessionReadsError) return json(error.status, { code: error.code, error: error.message });
        throw error;
      }
    }
    if (path === '/v1/push-subscriptions') {
      const answer = await push.request(request.method, grant.subject, sessions.device(request), () => readJson(request));
      return json(answer.status, answer.body);
    }
    if (path === '/v1/session-drafts' || path === '/v1/session-drafts/copy') {
      try {
        if (path === '/v1/session-drafts/copy') {
          if (request.method !== 'POST') return json(405, { error: 'Method is not allowed.' });
          return json(200, await sessionDrafts.copy(grant.subject, await readJson(request),
            () => !closing && !failed && sessions.expiresAt(request, grant) > Date.now()));
        }
        if (request.method === 'GET') return json(200, sessionDrafts.read(grant.subject));
        if (request.method === 'POST') return json(200, await sessionDrafts.save(grant.subject, await readJson(request)));
        return json(405, { error: 'Method is not allowed.' });
      } catch (error) {
        if (error instanceof SessionDraftsError) return json(error.status, { code: error.code, error: error.message });
        throw error;
      }
    }
    const outboxEntry = /^\/v1\/outbox\/([0-9a-f-]{36})\/(cancel|retry)$/.exec(path);
    if (path === '/v1/outbox' || outboxEntry) {
      try {
        if (outboxEntry) {
          if (request.method !== 'POST') return json(405, { error: 'Method is not allowed.' });
          if (outboxEntry[2] === 'cancel') { await sessionOutbox.cancel(grant.subject, outboxEntry[1]!); return json(200, { ok: true }); }
          return json(200, await sessionOutbox.retry(grant.subject, outboxEntry[1]!));
        }
        if (request.method === 'GET') return json(200, sessionOutbox.list(grant.subject));
        if (request.method === 'POST') return json(200, await sessionOutbox.create(grant.subject, await readJson(request)));
        return json(405, { error: 'Method is not allowed.' });
      } catch (error) {
        if (error instanceof OutboxError) return json(error.status, { code: error.code, error: error.message });
        throw error;
      }
    }
    if (path === '/v1/favorites' || path === '/v1/stars') {
      const saved = state.read().tenants.find(tenant => tenant.subject === grant.subject);
      const pending = saved?.broker.associations?.freezes.some(row => row.projection
        && !saved.favoritesSuccession?.receipts.some(entry => entry.token === row.receipt.token && entry.status === 'applied'));
      if (pending) {
        const authority = await activeOwner(owned);
        if (authority !== 'active' || closing || failed || sessions.expiresAt(request, grant) <= Date.now()) return json(authority === 'denied' ? 403 : 503, { error: 'Favorites are unavailable.' });
        let projected = false;
        committed.produce(state.read(), draft => { projected = projectSuccessionFavorites(draft, grant.subject); });
        if (projected) await state.mutate(draft => { projectSuccessionFavorites(draft, grant.subject, owned.authorityUntil > Date.now()); });
      }
    }
    if (path === '/v1/favorites') {
      try {
        if (request.method === 'GET') return json(200, favorites.list(grant.subject));
        if (request.method === 'POST') return json(200, await favorites.execute(grant.subject, await readJson(request)));
        return json(405, { error: 'Method is not allowed.' });
      } catch (error) {
        if (error instanceof StarError || isSuccessionCapacityError(error)) return json(error.status, { code: error.code, error: error.message });
        throw error;
      }
    }
    if (path === '/v1/stars') {
      try {
        if (request.method === 'GET') return json(200, { stars: stars.list(grant.subject) });
        if (request.method === 'POST') await stars.save(grant.subject, await readJson(request));
        else if (request.method === 'DELETE') await stars.remove(grant.subject, await readJson(request));
        else return json(405, { error: 'Method is not allowed.' });
        return json(200, { stars: stars.list(grant.subject) });
      } catch (error) {
        if (error instanceof StarError || isSuccessionCapacityError(error)) return json(error.status, { code: error.code, error: error.message });
        throw error;
      }
    }
    const destination = routeTenant(path, grant.subject) ?? owned;
    const unpinPreview = /^\/v1\/remote\/hosts\/([^/]+)\/previews\/pins\/([A-Za-z0-9_-]+)\/unpin$/.exec(path);
    if (unpinPreview && request.method === 'POST') {
      const [, hostId, nameId] = unpinPreview;
      if (!destination.broker.ownsHost(hostId!, grant.subject)) return json(403, { error: 'Only the Host owner can unpin tunnel names.' });
      await readJson(request);
      await destination.broker.previews.unpinName(hostId!, nameId!);
      return json(200, { pinned: false });
    }
    const pinPreview = /^\/v1\/remote\/hosts\/([^/]+)\/previews\/([A-Za-z0-9_-]+)\/pin$/.exec(path);
    if (pinPreview && request.method === 'POST') {
      const [, hostId, previewId] = pinPreview;
      if (!destination.broker.ownsHost(hostId!, grant.subject)) return json(403, { error: 'Only the Host owner can pin tunnel names.' });
      if (!subdomainAccess) return json(409, { error: 'Pinned tunnel names require dedicated tunnel domains.' });
      const body = await readJson(request);
      if (typeof body?.pinned !== 'boolean') return json(400, { error: 'Choose whether to pin the tunnel name.' });
      try {
        await destination.broker.previews.pinName(hostId!, previewId!, body.pinned);
        return json(200, { pinned: body.pinned });
      } catch (error) {
        if (error instanceof PreviewNameError) return json(error.status, { error: error.message });
        throw error;
      }
    }
    const openPreview = /^\/v1\/remote\/hosts\/([^/]+)\/previews\/([A-Za-z0-9_-]+)\/open$/.exec(path);
    if (openPreview && request.method === 'POST') {
      const hostId = openPreview[1]!; const previewId = openPreview[2]!;
      if (!destination.broker.ownsHost(hostId, grant.subject)) return json(403, { error: 'Only the Host owner can open previews.' });
      const registration = destination.broker.previews.lookup(hostId, previewId);
      if (!registration || !destination.broker.previews.bridge(hostId)) return json(503, { error: 'Preview is unavailable. Reconnect the Controller or register again.' });
      const body = await readJson(request);
      let original: URL;
      try { original = new URL(typeof body?.url === 'string' ? body.url : ''); } catch { return json(400, { error: 'Invalid preview URL.' }); }
      if (original.hostname === 'localhost') original.hostname = '127.0.0.1';
      if (original.origin !== registration.target || original.username || original.password) return json(400, { error: 'URL must match the registered local service.' });
      const prefix = `/p/${previewId}`;
      const path = !subdomainAccess && registration.pathMode === 'preserve' && original.pathname.startsWith(prefix + '/') ? original.pathname.slice(prefix.length) : original.pathname;
      if (subdomainAccess) {
        const tunnelOrigin = domainOrigin(destination.broker, hostId, previewId);
        const tunnelUrl = tunnelOrigin + path + original.search + original.hash;
        return body?.mode === 'link' ? json(200, { tunnelUrl }) : json(200, { entryUrl: tunnelOrigin + '/_arc/start?path=' + encodeURIComponent(path + original.search + original.hash) });
      }
      if (body?.mode === 'link') return json(200, { tunnelUrl: auth.origin + controllerPath({ hostId, previewId, previewPath: path + original.search + original.hash }) });
      return json(200, { entryUrl: previewAccess.issue({ source: request, subject: grant.subject, hostId, previewId, path: path + original.search + original.hash }) });
    }
    const revokeHost = /^\/v1\/remote\/hosts\/([^/]+)\/revoke$/.exec(path);
    const execute = async () => {
      const renameRoute = /^\/v1\/remote\/hosts\/([^/]+)\/session\/rename$/.exec(path);
      if (renameRoute && request.method === 'POST') {
        const input = await readJson(relative.clone());
        if (typeof input?.providerId !== 'string' || typeof input.nativeSessionId !== 'string') return json(400, { error: 'A native session identity is required.' });
        const identity = { hostId: decodeURIComponent(renameRoute[1]!), providerId: input.providerId, nativeSessionId: input.nativeSessionId };
        return withHostKey('session-name:' + JSON.stringify(identity), async () => {
          const response = await destination.broker.handleRequest(relative, context(request, grant));
          if (response?.ok) {
            const result = await response.clone().json() as { title: string };
            await sessionTitles.record(identity, result.title);
          }
          return response;
        });
      }
      if (request.method === 'POST' && /\/succession\/(prepare|cancel)$/.test(path)) {
        const selection = await readJson(relative.clone());
        if (selection?.preparation !== undefined && state.read().sessionMigrations?.some(item => item.subject === grant.subject && item.id === selection.operationId)) return json(409, { code: 'succession_identity_conflict', error: 'Operation identity belongs to legacy prompt editing.' });
      }
      const editRoute = /^\/v1\/remote\/hosts\/([^/]+)\/create$/.exec(path);
      const input = editRoute && request.method === 'POST' ? await readJson(relative.clone()) : undefined;
      if (!input?.editNativeSessionId) return destination.broker.handleRequest(relative, context(request, grant));
      if (typeof input.editNativeSessionId !== 'string' || typeof input.providerId !== 'string' || typeof input.operationId !== 'string') return json(400, { error: 'A complete prompt-edit identity is required.' });
      const operationId = input.operationId;
      const fromIdentity = { hostId: decodeURIComponent(editRoute![1]!), providerId: input.providerId, nativeSessionId: input.editNativeSessionId };
      return withHostKey('prompt-edit:' + JSON.stringify([grant.subject, fromIdentity]), async () => {
        try {
          const from = state.read().tenants.flatMap(value => value.broker.bindings).find(binding => binding.hostId === fromIdentity.hostId && binding.providerId === fromIdentity.providerId && binding.nativeSessionId === fromIdentity.nativeSessionId);
          if (!from || !destination.broker.canStarSession(fromIdentity, grant.subject)) return json(403, { error: 'Source session access is unavailable.' });
          migrations.check(grant.subject, fromIdentity, operationId);
          const response = await destination.broker.handleRequest(relative, context(request, grant));
          if (!response?.ok) return response;
          const result = await response.clone().json() as { agentId: string; nativeSessionId: string };
          await migrations.save(grant.subject, { id: operationId, from: { ...fromIdentity, agentId: from.agentId },
            to: { hostId: from.hostId, providerId: from.providerId, nativeSessionId: result.nativeSessionId, agentId: result.agentId }, createdAt: Date.now() });
          return response;
        } catch (error) { if (error instanceof StarError) return json(error.status, { code: error.code, error: error.message }); throw error; }
      });
    };
    const result = durable && auth.provider === 'mainsite' && revokeHost && request.method === 'POST' ? await withHostKey(revokeHost[1]!, async () => {
      const identity = destination.broker.gatewayKeyHost(revokeHost[1]!, grant.subject);
      if (identity) {
        await validateBootstrapBody(relative.clone());
        if (!context(request, grant).authorize!()) return json(401, { error: 'Session is unavailable.' });
        if (!await revokeGatewayHostKey(auth, { subject: grant.subject, ...identity })) {
          return json(503, { error: 'Host key revocation could not be completed. Retry revoking the Host.' });
        }
      }
      return execute();
    }) : await execute();
    if (result?.ok && request.method === 'GET' && /^\/v1\/remote\/hosts\/[^/]+\/previews$/.test(path)) {
      const snapshot = await result.json() as { registrations: Array<{ id: string }>; pinnedNames?: Array<{ nameId: string; target: string }> };
      const hostId = /^\/v1\/remote\/hosts\/([^/]+)/.exec(path)![1]!;
      return json(200, { ...snapshot, routing: subdomainAccess ? 'subdomain' : 'path',
        pinnedNames: (snapshot.pinnedNames ?? []).map(value => ({ ...value,
          ...(subdomainAccess ? { tunnelOrigin: previewDomainOrigin(value.nameId, options.previewDomain!, auth.origin) } : {}),
        })),
        registrations: snapshot.registrations.map(value => ({ ...value,
          ...(subdomainAccess ? { tunnelOrigin: domainOrigin(destination.broker, hostId, value.id) } : {}),
        })),
      });
    }
    if (request.method !== 'GET' && result) {
      const action = path === '/v1/remote/pairings' ? 'pairing_created' : path.startsWith('/v1/remote/pairings/') ? (request.method === 'DELETE' ? 'pairing_deleted' : 'pairing_revoked') : /\/revoke$/.test(path) ? 'host_revoked' : /\/rotate$/.test(path) ? 'credential_rotation_requested' : /\/stop$/.test(path) ? 'host_stop_requested' : /\/codex-daemon$/.test(path) ? 'codex_daemon_restart_requested' : /\/provider-executable$/.test(path) ? 'provider_executable_requested' : undefined;
      if (action) await security.record(grant.subject, action, result.ok ? 'allowed' : 'denied', /^\/v1\/remote\/hosts\/([^/]+)/.exec(path)?.[1]);
    }
    return result ?? (path === '/v1/providers' && request.method === 'GET'
      ? json(200, { protocolVersion: '1.8.0', type: 'provider_list', payload: { providers: [] } })
      : json(404, unavailableRoute(path)));
  }
  async function prepare(request: Request): Promise<{ accept(socket: RelaySocket): void } | Response | undefined> {
    const url = new URL(request.url);
    if (url.origin !== auth.origin) return json(403, {});
    if (url.pathname === '/ws/remote-host') {
      const bearer = /^Bearer ([^\s]+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
      const credential = bearer && hash(bearer);
      const owned = credential && [...tenants.values()].find(value => value.broker.snapshot().keys.some(([key, value]) => key === credential && value.expires > Date.now()));
      if (!owned) return json(401, {});
      const access = await activeOwner(owned);
      if (access !== 'active') return json(access === 'denied' ? 401 : 503, {});
      return owned.broker.prepareUpgrade(request, { connectionExpiresAt: () => failed || closing ? 0 : accountBacked ? owned.authorityUntil : undefined,
        connectionExpiryCode: () => owned.authorityDenied ? 1008 : 1013 });
    }
    const { grant } = await sessions.authenticate(request); if (!grant) return json(401, {});
    if (!originAllowed(request)) return json(403, {});
    const prefix = browserState(grant).basePath;
    if (!url.pathname.startsWith(prefix)) return json(403, {});
    const owned = tenants.get(grant.namespace); if (!owned) return json(404, {});
    const relative = relativeRequest(request, prefix);
    const route = new URL(relative.url);
    if (route.pathname === '/v1/session-channel') {
      const mode = route.searchParams.get('observation');
      if (mode !== 'session' && mode !== 'activity') return json(400, {});
      const count = () => [...browserChannels.values()].filter(channel => channel.subject === grant.subject).length;
      if (count() >= 16) return json(429, {});
      return { accept(socket: RelaySocket) {
        if (closing || failed || sessions.expiresAt(request, grant) <= Date.now()) { socket.close(1008, 'Session expired'); return; }
        if (count() >= 16) { socket.close(1013, 'Channel capacity reached'); return; }
        browserChannels.set(socket, { subject: grant.subject, expiresAt: () => sessions.expiresAt(request, grant), ...(route.searchParams.get('migrations') === '1' ? { migrations: new Set<string>() } : {}), ...(route.searchParams.get('titles') === '1' ? { titles: new Map<string, string>() } : {}), ...(route.searchParams.get('successions') === '1' ? { successions: new Set<string>() } : {}),
          // A page that knows the background state asks for it (background=1); an older page reads it as the state it falls back to.
          ...(['1', '2'].includes(route.searchParams.get('states') ?? '') ? { states: { snapshot: true, facts: route.searchParams.get('states') === '2', background: route.searchParams.get('background') === '1', hosts: new Map<string, string>(), entries: new Map<string, string>() } } : {}),
          ...(['1', '2'].includes(route.searchParams.get('reads') ?? '') ? { reads: { snapshot: true, marks: route.searchParams.get('reads') === '2', positions: new Map<string, string>() } } : {}),
          ...(route.searchParams.get('drafts') === '1' ? { drafts: { snapshot: true, revisions: new Map<string, number>() } } : {}),
          ...(route.searchParams.get('outbox') === '1' ? { outbox: { snapshot: true, entries: new Map<string, string>() } } : {}),
          ...(route.searchParams.get('groups') === '1' ? { groups: { snapshot: true, revisions: new Map<string, number>() } } : {}),
          ...(route.searchParams.get('lists') === '1' ? { lists: { subject: grant.subject, sent: new Map(), send: (json: string) => socket.send(json) } } : {}) });
        if (browserChannels.get(socket)!.lists) listSignals.opened(browserChannels.get(socket)!.lists!);
        socket.onClose(() => { browserChannels.delete(socket); queueSchedule(); });
        queueSchedule();
        // Clients that report which subscriptions are in use let the account's least recently used streams go first.
        // A page's report that a conversation went in or out of use may free a push reminder a page held back.
        const preemptible = route.searchParams.get('preemption') === '1' ? { ...preemption.channel(grant.subject), used: () => push.presence.changed(grant.subject) } : undefined;
        acceptSessionChannel(socket, mode, async (agentId, lastUsed) => {
          // Reuse the authenticated per-session route, including cross-Host sharing,
          // native binding recovery, expiry, and resource/command authorization.
          const target = new URL(request.url);
          target.pathname = `${prefix}v1/sessions/${encodeURIComponent(agentId)}/events`;
          target.search = '';
          let prepared = await prepare(new Request(target, request));
          if (preemptible && prepared instanceof Response && prepared.status === 429) {
            preemption.makeRoom(grant.subject, lastUsed());
            prepared = await prepare(new Request(target, request));
          }
          if (!prepared || prepared instanceof Response) return sessionSubscriptionRefusal(prepared);
          const accepted = prepared;
          // A stream of a conversation shows it to the account while the page uses it (push reminders wait for no such page).
          const shown = mode === 'session' ? [...tenants.values()].map(tenant => tenant.broker.sessionOf(agentId, grant.subject)).find(session => session !== undefined) : undefined;
          if (!preemptible && !shown) return accepted;
          return { accept(stream: RelaySocket) {
            // Other subscriptions may have opened while this one was prepared.
            if (preemptible) preemption.makeRoom(grant.subject, lastUsed());
            accepted.accept(stream);
            if (shown && stream.readyState === 1) stream.onClose(push.presence.add(grant.subject, shown, () => lastUsed() === Number.POSITIVE_INFINITY));
          } };
        }, { ...(route.searchParams.get('successions') === '1' ? { successions: 1 as const } : {}), ...(route.searchParams.get('lists') === '1' ? { lists: 1 as const } : {}) }, undefined, preemptible);
        publishMigrations(socket, browserChannels.get(socket)!);
        publishTitles(socket, browserChannels.get(socket)!);
        publishSuccessions(socket, browserChannels.get(socket)!);
        publishStates(socket, browserChannels.get(socket)!);
        publishReads(socket, browserChannels.get(socket)!);
        publishDrafts(socket, browserChannels.get(socket)!);
        publishOutbox(socket, browserChannels.get(socket)!);
        publishGroups(socket, browserChannels.get(socket)!);
      } };
    }
    const destination = routeTenant(route.pathname, grant.subject) ?? owned;
    return await destination.broker.prepareUpgrade(relative, context(request, grant)) ?? json(404, {});
  }
  function isPreviewRequest(url: URL): boolean {
    return isPreviewDomain(url.origin, options.previewDomain, auth.origin) || url.origin === previewOrigin && (previewOrigin !== auth.origin || url.pathname === '/_arc/enter' || url.pathname === '/p' || url.pathname.startsWith('/p/'));
  }
  async function handlePreview(request: Request): Promise<Response> {
    const isolated = isPreviewDomain(request.url, options.previewDomain, auth.origin);
    const accessManager = isolated ? subdomainAccess! : previewAccess;
    const entry = await accessManager.handle(request); if (entry) return entry;
    const access = await accessManager.authenticate(request);
    if (access instanceof Response) {
      const url = new URL(request.url);
      if (isolated && access.status === 401 && request.method === 'GET' && ['document', 'iframe'].includes(request.headers.get('sec-fetch-dest') ?? '')) return subdomainAccess!.challenge(request);
      const match = /^\/p\/([A-Za-z0-9_-]{1,128})(\/.*)?$/.exec(url.pathname);
      if (access.status === 401 && request.method === 'GET' && request.headers.get('sec-fetch-dest') === 'document' && match) {
        const host = [...tenants.values()].flatMap(value => value.broker.previews.snapshot()).find(value => value.snapshot.registrations.some(item => item.id === match[1]));
        if (host) return new Response(null, { status: 303, headers: { 'cache-control': 'no-store', location: auth.origin + controllerPath({ hostId: host.hostId, previewId: match[1], previewPath: (match[2] ?? '/') + url.search }) } });
      }
      return access;
    }
    if (request.headers.get('service-worker') === 'script' || request.headers.get('sec-fetch-dest') === 'serviceworker') return json(403, { error: 'Service workers are not supported in local previews.' });
    if (isolated && new URL(request.url).pathname === '/_arc/frame.js' && request.method === 'GET') return new Response(previewFrameScript(auth.origin),
      { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
    const owned = [...tenants.values()].find(value => value.broker.ownsHost(access.hostId, access.subject));
    const registration = owned?.broker.previews.lookup(access.hostId, access.previewId);
    const bridge = owned?.broker.previews.bridge(access.hostId);
    if (!bridge || !registration) return json(503, { error: 'Controller preview is unavailable.' });
    const abort = new AbortController();
    const cancel = () => abort.abort(); request.signal.addEventListener('abort', cancel, { once: true });
    if (request.signal.aborted) cancel();
    const unwatch = accessManager.watch(access, cancel);
    const cleanup = () => { unwatch(); request.signal.removeEventListener('abort', cancel); };
    try {
      const route = { ...registration, root: isolated, cookiePrefix: auth.cookiePrefix };
      const outgoing = previewRequest(request, route);
      const activity = () => { if (!abort.signal.aborted && accessManager.activity(access)) owned!.broker.previews.activity(access.hostId, access.previewId); };
      activity();
      const result = await bridge.fetch(access.previewId, { ...outgoing, body: previewTrafficBody(outgoing.body, activity), signal: abort.signal });
      activity();
      const responseHeaders = previewResponseHeaders(result.headers, route, outgoing.path);
      if (!result.body || request.method === 'HEAD' || [204, 304].includes(result.status)) { cleanup(); return new Response(null, { status: result.status, headers: responseHeaders }); }
      const adapted = await adaptPreviewContent({ body: previewTrafficBody(result.body, activity)!, headers: responseHeaders, route, requestPath: outgoing.path, status: result.status });
      const headers = adapted.headers;
      const reader = adapted.body!.getReader();
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try { const part = await reader.read(); if (part.done) { cleanup(); controller.close(); } else controller.enqueue(part.value); }
          catch (error) { cleanup(); controller.error(error); }
        },
        async cancel() { cancel(); cleanup(); await reader.cancel().catch(() => undefined); },
      }, { highWaterMark: 0 });
      return new Response(body, { status: result.status, headers });
    } catch (error) { cancel(); cleanup(); return json(502, { error: error instanceof PreviewContentError ? error.message : 'Local preview request failed. Check the local service and its preview base path.' }); }
  }
  async function preparePreviewUpgrade(request: Request): Promise<{ protocol?: string; accept(socket: TunnelSocket): void } | Response | undefined> {
    const url = new URL(request.url);
    if (!isPreviewRequest(url) && url.pathname !== '/ws/preview-tunnel') return undefined;
    try {
      await scheduling; available();
      if (url.origin === auth.origin && url.pathname === '/ws/preview-tunnel') {
        const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get('authorization') ?? '')?.[1];
        const owned = token && [...tenants.values()].find(value => value.broker.tunnelHost(token));
        if (!owned || !token) return json(401, {});
        const status = await activeOwner(owned);
        if (status !== 'active') return json(status === 'denied' ? 401 : 503, {});
        return { accept(socket) { owned.broker.acceptTunnel(token, socket); } };
      }
      const isolated = isPreviewDomain(url.origin, options.previewDomain, auth.origin);
      const accessManager = isolated ? subdomainAccess! : previewAccess;
      if (!isolated && url.origin !== previewOrigin) return json(403, {});
      const access = await accessManager.authenticate(request); if (access instanceof Response) return access;
      const owned = [...tenants.values()].find(value => value.broker.ownsHost(access.hostId, access.subject));
      const registration = owned?.broker.previews.lookup(access.hostId, access.previewId);
      const bridge = owned?.broker.previews.bridge(access.hostId);
      if (!bridge || !registration) return json(503, {});
      const route = { ...registration, root: isolated, cookiePrefix: auth.cookiePrefix };
      const outgoing = previewRequest(request, route);
      const abort = new AbortController();
      let applicationSocket: TunnelSocket | undefined;
      let revoked = false;
      const revoke = () => { revoked = true; abort.abort(); applicationSocket?.close(1008, 'Preview access revoked'); };
      const unwatch = accessManager.watch(access, revoke);
      request.signal.addEventListener('abort', revoke, { once: true });
      if (request.signal.aborted) revoke();
      let prepared: Awaited<ReturnType<typeof bridge.prepareWebSocket>>;
      try {
        prepared = await bridge.prepareWebSocket(access.previewId, { path: outgoing.path, headers: outgoing.headers,
          protocols: (request.headers.get('sec-websocket-protocol') ?? '').split(',').map(value => value.trim()).filter(Boolean), signal: abort.signal });
      } catch (error) {
        unwatch(); request.signal.removeEventListener('abort', revoke); throw error;
      }
      if ('status' in prepared) { unwatch(); request.signal.removeEventListener('abort', revoke); return json(prepared.status, { error: prepared.message }); }
      if (revoked || await accessManager.authenticate(request) instanceof Response) {
        revoke(); unwatch(); request.signal.removeEventListener('abort', revoke); return json(401, {});
      }
      return { protocol: prepared.protocol, accept(socket) {
        applicationSocket = socket;
        socket.onClose(() => { unwatch(); request.signal.removeEventListener('abort', revoke); });
        if (revoked) socket.close(1008, 'Preview access revoked'); else {
          const activity = () => { if (!revoked && accessManager.activity(access)) owned!.broker.previews.activity(access.hostId, access.previewId); };
          activity(); prepared.accept(previewTrafficSocket(socket, activity));
        }
      } };
    } catch { return json(503, { error: 'Preview WebSocket is unavailable.' }); }
  }
  async function refresh(): Promise<void> {
    if (refreshing) return refreshing;
    available();
    const operation = (async () => {
      const now = Date.now(); renewalAt = now + 60_000;
      enforceChannels();
      for (const [namespace, owned] of tenants) {
        owned.broker.enforceExpiry();
        if (!accountBacked && owned.expiresAt <= now) { tenants.delete(namespace); owned.broker.close(); }
      }
      await state.mutate(draft => {
        draft.loginChallenges = draft.loginChallenges.filter(([, value]) => value.expiresAt > now);
        draft.consumedProofs = draft.consumedProofs.filter(([, expires]) => expires * 1000 > now);
        if (!accountBacked) draft.tenants = draft.tenants.filter(value => tenants.has(value.namespace));
      });
      const renewOwners = async (force = false) => {
        const due = [...tenants.values()].filter(owned => force || owned.authorityRefreshAt <= Date.now());
        for (let index = 0; index < due.length; index += 4) {
          await Promise.all(due.slice(index, index + 4).map(owned => activeOwner(owned, true)));
        }
      };
      // Host authorization must not queue behind every saved browser login.
      // Recheck due owners between browser batches even during a long refresh.
      await renewOwners(true);
      await sessions.refreshAll(renewOwners);
      await previewAccess.enforce();
    })();
    refreshing = operation;
    try { await operation; } finally { refreshing = undefined; queueSchedule(); await scheduling; }
  }
  return {
    preparePreviewUpgrade,
    async fetch(request: Request): Promise<Response | undefined> {
      try {
        await scheduling; available(); const response = await handle(request); await scheduling; available();
        if (response) { response.headers.set('cache-control', 'no-store'); response.headers.set('referrer-policy', 'no-referrer'); response.headers.set('x-content-type-options', 'nosniff'); }
        return response;
      } catch (error) {
        return error instanceof SharingError ? json(error.status, { code: error.code, error: error.message }) : json(503, { error: 'Relay request failed.' });
      }
    },
    async prepareUpgrade(request: Request): Promise<{ accept(socket: RelaySocket): void } | Response | undefined> {
      try { await scheduling; available(); const prepared = await prepare(request); await scheduling; available(); return prepared; } catch { return json(503, {}); }
    },
    refresh,
    /** Loads the head index of every Host the journal store holds, so the first open of a Host does not wait for it. A host that builds the journal service itself loads it itself, before it accepts connections. */
    async loadJournalIndex() { await journalService?.loadAllServed(); },
    async close() {
      if (closing) return;
      closing = true;
      windows.close(); listSignals.close();
      for (const socket of browserChannels.keys()) socket.close(1001, 'Relay stopped');
      browserChannels.clear();
      previewAccess.close(); subdomainAccess?.close(); sessions.close(); await scheduling.catch(() => undefined); await scheduler.cancel();
      for (const owned of tenants.values()) owned.broker.close();
      await Promise.all([...tenants.values()].map(owned => owned.broker.settled()));
      await diagnostics.close(); await state.close(); tenants.clear();
    },
  };
}
function json(status: number, value: unknown) { return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } }); }
