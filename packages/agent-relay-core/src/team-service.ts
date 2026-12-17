import { held, fenced } from './team-maintenance.js';
/**
 * Teams on the Relay: the `TeamBroker` wired to the Relay's saved state, with the account's chains beside it.
 *
 * Contract. `teams` changes only through `TeamBroker`'s `change`, which commits one draft of `BrokerState`: only the Teams a change touches
 * are copied, measured and validated; a Team over its bound first loses its oldest settled receipts; a change may shrink a Team or the
 * Relay's saved state but never grow either past its bound (`Team storage capacity reached.`), and an unchanged result commits nothing.
 * `resolveRole` names the session that holds a role on a Host now, across handoffs; it throws when the Host is not known. A Host that does
 * not announce Teams or tasks is refused with a 409 that says to update the Controller.
 */
import { isReconnecting } from './host-reconnect.js';
import { validChains } from './broker-state.js';
import { isAccountLibrary, isUnattendedState, type AccountLibrary, type BotChain, type ChainThresholds, type UnattendedState } from '@orchardworks/agent-remote-protocol';
import { emptyUnattended } from './unattended.js';
import { defaultBrokerScheduler, RELAY_SOCKET_OPEN } from './transport.js';
import { isDeepStrictEqual } from 'node:util';
import { resolveRoleSuccession, type NativeSessionRef } from '@orchardworks/agent-remote-protocol';
import type { BrokerState } from './broker-state.js';
import { BrokerError, type Host, type HostBrokerOptions } from './broker-types.js';
import { committed, detached } from './drafts.js';
import { TEAM_RECORD_BYTES, teamBytes, teamStateBytes, trimTeamDeliveryReceipts, validSavedTeam, invalidTeamError, type SavedTeam } from './team-delivery.js';
import { createHostPlaces } from './host-places.js';
import { botHostNotes, type HostNotes } from './host-notes.js';
import { type TurnLedgers, TeamBroker, teamMessageBudgetBytes } from './teams.js';
import type { MigrationPorts } from './bot-migration.js';
import type { HostSession } from './host-session.js';
import type { Succession } from './succession-service.js';

export interface TeamServicePorts {
  brokerState: BrokerState;
  options: Pick<HostBrokerOptions, 'attachments' | 'stateRoom' | 'assistantGroups' | 'placeBot' | 'setMission' | 'setMemory' | 'setChief' | 'setPrimary' | 'scheduler' | 'alertChain' | 'rebindBot'>;
  /** What moving a bot needs of the broker's journals, sessions and warm sets (`bot-migration.ts`); read when used, because they are built after the Teams. */
  migration?: Pick<MigrationPorts, 'hasJournal' | 'createSession' | 'release' | 'readPage'>;
  now: () => number;
  requireHost(hostId: string): Host;
  hostNotes: HostNotes;
  /** A bot's current presence (`presence-service.ts`); read when used, because the service is built after the Teams. */
  presence?(botKey: string): { state: string; reason?: string; failure?: string } | undefined;
  /** A Host call; read when used, because the Host session is built after the Teams. */
  rpc: HostSession['rpc'];
  assertAssociationOpen: Succession['assertOpen'];
  associationSource: Succession['source'];
  prefixRecords: Succession['prefixRecords'];
}

export function createTeamService(ports: TeamServicePorts) {
  const { brokerState, options, now } = ports;
  /** The session that holds the role of a session on a Host now, across handoffs. */
  function resolveRole(hostId: string, providerId: string, anchorNativeId: string): NativeSessionRef {
    const host = brokerState.hosts.get(hostId);
    if (!host) throw new Error('Team recipient Host is unavailable.');
    return resolveRoleSuccession(ports.associationSource(host, providerId, anchorNativeId), ports.prefixRecords(host)).target;
  }
  const chains = {
    read: () => brokerState.chains ?? [],
    change: <T>(update: (chains: BotChain[]) => T) => brokerState.commit(draft => {
      const next = structuredClone(brokerState.chains ?? []), value = structuredClone(update(next));
      if (!validChains(next)) throw new Error('Invalid chains.');
      draft.chains = next; return { value, publish() { brokerState.chains = next; } };
    }),
    thresholds: () => brokerState.chainThresholds ?? {},
    setThresholds: (thresholds: ChainThresholds) => brokerState.commit(draft => {
      const next = structuredClone(thresholds);
      draft.chainThresholds = next; return { value: undefined, publish() { brokerState.chainThresholds = next; } };
    }),
  };
  const unattended = {
    read: () => brokerState.unattended ?? emptyUnattended(),
    change: <T>(update: (state: UnattendedState) => T) => brokerState.commit(draft => {
      const next = structuredClone(brokerState.unattended ?? emptyUnattended()), value = structuredClone(update(next));
      if (!isUnattendedState(next)) throw new Error('Invalid unattended state.');
      draft.unattended = next; return { value, publish() { brokerState.unattended = next; } };
    }),
  };
  const library = {
    read: () => brokerState.library ?? { about: [], skills: [] },
    change: <T>(update: (library: AccountLibrary) => T) => brokerState.commit(draft => {
      const next = structuredClone(brokerState.library ?? { about: [], skills: [] }), value = structuredClone(update(next));
      if (!isAccountLibrary(next)) throw new Error('Invalid library.');
      draft.library = next; return { value, publish() { brokerState.library = next; } };
    }),
  };
  const places = createHostPlaces({ hosts: () => [...brokerState.hosts.values()], now: ports.now, rpc: (host, method, path, sessionId, body) => ports.rpc(host, method, path, sessionId, body) });
  const scheduler = options.scheduler ?? defaultBrokerScheduler;
  const rebindBot = options.rebindBot;
  const migration: MigrationPorts | undefined = ports.migration && rebindBot ? { ...ports.migration, scheduler,
    hostName: hostId => places.name(hostId),
    folder: (hostId, providerId, where, request) => places.folderRepository(hostId, providerId, where, request),
    target: async (hostId, providerId) => {
      const place = (await places.detail(hostId).catch(() => undefined))?.place;
      return place ? { name: place.name, online: place.online, overloaded: place.load === 'overloaded', providerPresent: place.providers.includes(providerId) } : undefined;
    },
    activity: (hostId, providerId, nativeSessionId) => {
      const state = brokerState.hosts.get(hostId)?.sessionStates?.states.get(JSON.stringify([providerId, nativeSessionId]))?.state;
      // A bot whose background work still runs is not idle: moving it would end that work.
      return state === 'running' || state === 'background' ? 'working' : state === 'waiting' ? 'needs_you' : 'idle';
    },
    rebind: (bot, binding) => rebindBot(bot.botId, binding) } : undefined;
  const teams = new TeamBroker({ chains, unattended, library, ...(options.alertChain ? { alertChain: options.alertChain } : {}),
    resolveSession: resolveRole,
    held: member => held(brokerState, member),
    assertWriter(hostId) { if (fenced(brokerState, hostId)) throw new BrokerError(409, 'writer_fenced', 'Team writer is isolated.'); },
    hostNotes: botHostNotes(ports.hostNotes, () => brokerState.hosts.values()),
    places,
    scheduler,
    ...(migration ? { migration } : {}),
    assertRecipient: target => ports.assertAssociationOpen(target),
    assertRecipientSupport(hostId, generic) {
      const host = ports.requireHost(hostId);
      if (generic && host.teamSuccession !== 1) throw new BrokerError(409, 'team_succession_upgrade_required', 'Update the Controller to hand off Team members.');
    },
    ...(options.attachments ? { attachments: options.attachments } : {}),
    now, read: () => brokerState.teams,
    change: update => brokerState.commit(draft => {
      // Only the Teams a change touches are copied, measured and validated; the others stay the committed objects.
      let ledgers: TurnLedgers | undefined;
      const usage = () => ledgers ??= structuredClone({ receipts: brokerState.chainReceipts ?? {}, chains: brokerState.chains ?? [], unattended: brokerState.unattended ?? emptyUnattended() });
      let value!: ReturnType<typeof update>;
      let next = committed.produce(brokerState.teams, teams => { value = structuredClone(detached(update(teams, usage))); });
      const previous = new Map(brokerState.teams.map(team => [team.id, team]));
      const changed = (team: SavedTeam) => team !== previous.get(team.id);
      // A Team over its bound first loses its oldest settled receipts.
      if (next.some(team => changed(team) && teamBytes(team) > TEAM_RECORD_BYTES)) next = committed.produce(next, teams => {
        next.forEach((team, index) => { if (changed(team)) trimTeamDeliveryReceipts(teams[index]!, TEAM_RECORD_BYTES, teamBytes(team)); });
      });
      const sameLedgers = !ledgers || isDeepStrictEqual(ledgers.receipts, brokerState.chainReceipts ?? {}) &&
        isDeepStrictEqual(ledgers.chains, brokerState.chains ?? []) && isDeepStrictEqual(ledgers.unattended, brokerState.unattended ?? emptyUnattended());
      if (sameLedgers && (next === brokerState.teams || next.length === brokerState.teams.length && next.every((team, index) => team === brokerState.teams[index] || isDeepStrictEqual(team, brokerState.teams[index])))) return { value, unchanged: true, publish() {} };
      // A write answers for the Teams it changed: one kept invalid as stored (`team-quarantine.ts`) blocks only writes to itself.
      const unchecked = next.filter(team => changed(team) && !brokerState.validTeams.has(team));
      const invalid = unchecked.find(team => !validSavedTeam(team));
      if (invalid) throw invalidTeamError(invalid);
      if (unchecked.some(team => teamMessageBudgetBytes(team) > 128 * 1024)) throw new Error('Team storage capacity reached.');
      for (const team of unchecked) brokerState.validTeams.add(team);
      // A change may not grow a Team beyond its bound, nor the Relay beyond its own; it may still shrink either.
      const grown = (team: SavedTeam) => teamBytes(team) > (previous.has(team.id) ? teamBytes(previous.get(team.id)!) : 0);
      if (next.some(team => changed(team) && teamBytes(team) > TEAM_RECORD_BYTES && grown(team))) throw new Error('Team storage capacity reached.');
      const growth = teamStateBytes(next) - teamStateBytes(brokerState.teams);
      if (growth > 0 && options.stateRoom && growth > options.stateRoom().growth) throw new Error('Team storage capacity reached.');
      // A report receipt must never be saved apart from either ledger or the input it authorized.
      if (ledgers) {
        if (!validChains(ledgers.chains)) throw new Error('Invalid chains.');
        if (!isUnattendedState(ledgers.unattended)) throw new Error('Invalid unattended state.');
        draft.chains = ledgers.chains;
        if (Object.keys(ledgers.receipts).length) draft.chainReceipts = ledgers.receipts;
        draft.unattended = ledgers.unattended;
      }
      draft.teams = next;
      return { value, publish() {
        brokerState.teams = next;
        if (ledgers) { brokerState.chainReceipts = draft.chainReceipts; brokerState.chains = ledgers.chains; brokerState.unattended = ledgers.unattended; }
      } };
    }),
    assertHost(hostId, providerId) { const host = ports.requireHost(hostId); if (!host.teamManagement) throw new Error('Update the Controller to use Teams.'); if (!host.providers.some(provider => provider.providerId === providerId)) throw new Error('Provider is unavailable on this Host.'); },
    async createSeat(hostId, seat) {
      const result = await ports.rpc(ports.requireHost(hostId), 'POST', '/remote/team/create-seat', undefined, JSON.stringify(seat));
      const value = JSON.parse(result.body); if (result.status !== 200) throw new Error(value.error ?? 'Team session creation failed.'); return value;
    },
    tasks: {
      capable: hostId => brokerState.hosts.get(hostId)?.tasks === 1,
      readOnly: (hostId, providerId) => !!brokerState.hosts.get(hostId)?.providers.some(provider => provider.providerId === providerId && provider.sessionAccess?.readOnly),
      nativeGoals: (hostId, providerId) => !!brokerState.hosts.get(hostId)?.providers.some(provider => provider.providerId === providerId && provider.sessionGoals?.native && provider.sessionGoals.origins.includes('automatic')),
      assertHost(hostId) { if (ports.requireHost(hostId).tasks !== 1) throw new BrokerError(409, 'tasks_upgrade_required', 'Update the Controller to use tasks.'); },
    },
    // Hosts that run tasks also bind assistants' main sessions to links.
    ...(options.assistantGroups ? { assistants: { groups: options.assistantGroups, capable: (hostId: string) => brokerState.hosts.get(hostId)?.tasks === 1,
      host: (hostId: string) => { const host = brokerState.hosts.get(hostId); if (host?.uninstalledAt !== undefined) return { online: false, uninstalledAt: host.uninstalledAt }; return host?.ready === true && host.socket?.readyState === RELAY_SOCKET_OPEN ? { online: true } : { online: false, ...(host && isReconnecting(host, now()) ? { reconnecting: true as const } : {}), ...(host?.offlineAt !== undefined ? { offlineSince: host.offlineAt } : {}) }; },
      ...(ports.presence ? { presence: ports.presence } : {}),
      residency: (hostId: string, providerId: string, nativeSessionId: string) => {
        const states = brokerState.hosts.get(hostId)?.sessionStates?.states;
        if (!states) return undefined;
        const state = states.get(JSON.stringify([providerId, nativeSessionId]));
        return { resident: state?.resident === true, ...(state?.openFailure ? { openFailure: state.openFailure } : {}) };
      },
      providerAvailable: (hostId: string, providerId: string) => { const host = brokerState.hosts.get(hostId); return host ? host.providers.some(provider => provider.providerId === providerId) : undefined; },
      providerLabel: (providerId: string) => [...brokerState.hosts.values()].flatMap(host => host.providers).find(provider => provider.providerId === providerId)?.displayName,
      models: async (hostId: string, providerId: string, nativeSessionId: string) => {
        const result = await ports.rpc(ports.requireHost(hostId), 'POST', '/remote/team/session-models', undefined, JSON.stringify({ providerId, nativeSessionId }));
        if (result.status !== 200) return undefined;
        const value = JSON.parse(result.body) as { models?: unknown };
        return Array.isArray(value.models) ? value.models.filter((item): item is string => typeof item === 'string') : undefined;
      }, ...(options.placeBot ? { placeBot: options.placeBot } : {}), ...(options.setMission ? { setMission: options.setMission } : {}), ...(options.setMemory ? { setMemory: options.setMemory } : {}), ...(options.setChief ? { setChief: options.setChief } : {}), ...(options.setPrimary ? { setPrimary: options.setPrimary } : {}) } } : {}),
  });
  return { teams, resolveRole };
}
