import { liveSubSessionActivity, PRESENCE_ACTIONS, type BotMove, type DelegatedWork, type FirstReplySummary, type PresenceAction, type PresenceRecord, type SubSessionLive, type TaskView, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { accountDirectory, type Assistant } from './assistants.js';
import { BrokerError, type Binding, type Host } from './broker-types.js';
import { isReconnecting } from './host-reconnect.js';
import type { HostWarm } from './host-warm.js';
import { observationOf, type PresenceWorld } from './presence-facts.js';
import { createPresenceLedger, type PresenceIncidentRequest } from './presence-ledger.js';
import type { RelayIds } from './relay-ids.js';
import { RELAY_SOCKET_OPEN, type BrokerScheduler } from './transport.js';

/**
 * Presence service: keeps each standing bot's presence current from what the Relay holds, records its transitions and abnormal episodes (`presence-ledger.ts`), answers the owner's reads
 * and carries out the owner's actions on a bot's runtime (`bot-presence.md`, P5 to P12).
 *
 * Contract.
 * - S1 `refresh` reads every standing bot of the account (`accountDirectory`): its Host (connected, inside its grace, uninstalled), the Host's providers, and the session states and residency the Host's Controller
 *   reported; it feeds the ledger through the shared rule (`presence-facts.ts`). It runs after a state report, a Host connecting or going away, and every `PRESENCE_TICK_MS` once started, which also ends a grace
 *   and finds a turn without progress; calls within `PRESENCE_DEBOUNCE_MS` run once. A bot that left the roster loses its record.
 * - S2 `record` is what the owner reads: the current presence with its cause, the actions that make sense now (prepare for a dormant bot or one online only through its delegated work, retry for one that cannot open, release for an online one, each only for a
 *   Controller that takes commands and while it is connected; release also needs the session bound on the Relay, which a resident one always is), and the history, newest first, with the bot's moves between Hosts (`moves`, newest first) when it has any.
 * - S3 `act` refuses an action that is not offered now (409), a Host whose Controller does not take commands (501) and a bot that is not on the account (404). Release of a bot that is working or waiting for the
 *   person is refused with its own words (409 `presence_busy`). A prepare or retry of a session the Relay has not bound yet first attaches it as a page's open does (`attach`), which binds it and starts its
 *   runtime, and answers that open's failure. A release first lets go of the Controller streams of the pages that show the bot (`released`), which keep reading its journal and open a
 *   new stream with their next message; then it hands the command to the Host's warm set (`host-warm.ts`, H6) and answers the record. The state changes when the Controller reports it, never before.
 * - S4 An incident for an abnormal episode is written on the bot's Host through the incident route (`/remote/incidents`, `presence`): codes and a duration only; a Host that does not offer incidents gets none.
 * - S5 A bot's delegated work is its sub-sessions (`subSessions`) that work as `liveSubSessionActivity` reads them with what each one's own Host reports now, so a state report from any Host refreshes it.
 *
 * Ports: the account's groups, the Hosts and their bindings, the clock, the scheduler, ids, the Host call, the attach of a session and the warm set. State is in memory: records are rebuilt after a Relay restart.
 */
export const PRESENCE_TICK_MS = 10_000;
export const PRESENCE_DEBOUNCE_MS = 250;

export interface PresenceServicePorts {
  groups(): readonly WindowGroup[];
  hosts(): Iterable<Host>;
  bindings(): Iterable<Binding>;
  now(): number;
  scheduler: BrokerScheduler;
  ids: RelayIds;
  rpc(host: Host, method: 'GET' | 'POST', path: string, sessionId: string | undefined, body?: string): Promise<{ status: number; body: string }>;
  warm: Pick<HostWarm, 'command'>;
  /** Attaches a session on its Host as a page's open does: binds it on the Relay and starts its runtime. */
  attach(host: Host, session: { providerId: string; nativeSessionId: string }): Promise<Binding>;
  /** The owner let the session's runtime sleep: the pages that show it stop holding it and keep reading its journal. */
  released?(binding: Binding): void;
  /** The bot's moves between Hosts, newest first, kept with its board (`bot-migration.md`). */
  moves?(botId: string): BotMove[] | undefined;
  /** How long the person waits for the bot's first word, kept with its inbox (`first-reply.ts`). */
  firstReply?(botId: string): FirstReplySummary | undefined;
  /** The sub-sessions the bot's main session started, as the Teams hold them (`botSubSessions`). */
  subSessions?(owner: { hostId: string; providerId: string; nativeSessionId: string }): ReadonlyArray<{ view: TaskView; held: boolean }>;
}

export function createPresenceService(ports: PresenceServicePorts) {
  const { now } = ports;
  const hostById = (hostId: string) => { for (const host of ports.hosts()) if (host.id === hostId) return host; return undefined; };
  const connected = (host: Host) => host.uninstalledAt === undefined && host.ready === true && host.socket?.readyState === RELAY_SOCKET_OPEN;
  const stateKey = (bot: Assistant) => JSON.stringify([bot.providerId, bot.nativeSessionId]);
  const staleSince = new Map<string, number>();
  let timer: unknown, debounce: unknown;

  async function writeIncident(request: PresenceIncidentRequest): Promise<string | undefined> {
    const host = request.hostId ? hostById(request.hostId) : undefined;
    if (!host || !host.incidents || !connected(host)) return undefined;
    const report = { requestId: `presence-${ports.ids.uuid().replace(/[^a-zA-Z0-9]/g, '').slice(0, 24)}`,
      presence: { cause: request.cause, ...(request.reason ? { reason: request.reason } : {}), ...(request.failure ? { failure: request.failure } : {}), ...(request.providerId ? { providerId: request.providerId } : {}),
        ...(request.durationMs === undefined ? {} : { durationMs: request.durationMs }) } };
    const result = await ports.rpc(host, 'POST', '/remote/incidents', undefined, JSON.stringify(report));
    if (result.status !== 200 && result.status !== 201) return undefined;
    try { const id = (JSON.parse(result.body) as { id?: unknown }).id; return typeof id === 'string' ? id : undefined; } catch { return undefined; }
  }
  const ledger = createPresenceLedger({ now, incident: writeIncident });

  const bots = () => accountDirectory(ports.groups()).filter(item => item.key.startsWith('b_'));
  /** What a sub-session's own Host reports of its session now: connected or not, its state and whether its runtime is resident once the Host reported states. */
  function liveOf(worker: TaskView['worker']): SubSessionLive | undefined {
    const host = hostById(worker.hostId);
    if (!host) return undefined;
    const condition = host.uninstalledAt !== undefined ? 'uninstalled' : connected(host) ? 'online' : isReconnecting(host, now()) ? 'reconnecting' : 'offline';
    const states = condition === 'online' ? host.sessionStates?.states : undefined, entry = worker.nativeSessionId ? states?.get(JSON.stringify([worker.providerId, worker.nativeSessionId])) : undefined;
    return { host: condition, ...(entry ? { state: entry.state } : {}), ...(states && worker.nativeSessionId ? { resident: entry?.resident === true } : {}) };
  }
  function delegatedOf(bot: Assistant): DelegatedWork | undefined {
    const working = (ports.subSessions?.({ hostId: bot.hostId, providerId: bot.providerId, nativeSessionId: bot.nativeSessionId }) ?? [])
      .filter(({ view, held }) => liveSubSessionActivity(view, liveOf(view.worker), held) === 'working').length;
    return working ? { subSessions: working, subagents: 0 } : undefined;
  }
  function worldOf(bot: Assistant): PresenceWorld {
    const host = hostById(bot.hostId);
    const states = host?.sessionStates?.states, entry = states?.get(stateKey(bot));
    if (entry?.staleWaiting) { if (!staleSince.has(bot.key)) staleSince.set(bot.key, now()); } else staleSince.delete(bot.key);
    return { now: now(), bot: { hostId: bot.hostId, providerId: bot.providerId },
      host: host ? { online: connected(host), ...(isReconnecting(host, now()) ? { reconnecting: true } : {}), ...(host.uninstalledAt !== undefined ? { uninstalled: true } : {}) } : undefined,
      providerAvailable: host ? host.providers.some(provider => provider.providerId === bot.providerId) : undefined,
      reports: states ? { ...(entry ? { session: { state: entry.state, changedAt: entry.changedAt, ...(entry.resident ? { resident: true } : {}), ...(entry.openFailure ? { openFailure: entry.openFailure } : {}), ...(entry.staleWaiting ? { staleWaiting: true } : {}) } } : {}) } : undefined,
      ...(staleSince.has(bot.key) ? { staleSince: staleSince.get(bot.key)! } : {}), ...((delegated => delegated ? { delegated } : {})(delegatedOf(bot))) };
  }

  function refresh(): void {
    const roster = bots();
    for (const bot of roster) ledger.observe(bot.key, observationOf(worldOf(bot)));
    ledger.retain(new Set(roster.map(bot => bot.key)));
    for (const key of staleSince.keys()) if (!roster.some(bot => bot.key === key)) staleSince.delete(key);
  }
  function tick(): void { refresh(); timer = ports.scheduler.setTimeout(tick, PRESENCE_TICK_MS); }
  /** Runs `refresh` soon, once for any number of calls, and keeps the periodic pass going. */
  function changed(): void {
    if (timer === undefined) timer = ports.scheduler.setTimeout(tick, PRESENCE_TICK_MS);
    if (debounce !== undefined) return;
    debounce = ports.scheduler.setTimeout(() => { debounce = undefined; refresh(); }, PRESENCE_DEBOUNCE_MS);
  }
  function stop(): void { if (timer !== undefined) ports.scheduler.clearTimeout(timer); if (debounce !== undefined) ports.scheduler.clearTimeout(debounce); timer = debounce = undefined; }

  const bindingOf = (bot: Assistant) => [...ports.bindings()].find(item => item.hostId === bot.hostId && item.providerId === bot.providerId && item.nativeSessionId === bot.nativeSessionId);
  function actionsOf(bot: Assistant): PresenceAction[] {
    const host = hostById(bot.hostId), current = ledger.current(bot.key);
    if (!host || !host.presenceActions || !connected(host) || !current) return [];
    // Online only because work goes on for it: its own runtime is still dormant, or cannot be opened.
    const entry = host.sessionStates?.states.get(stateKey(bot)), notResident = current.state === 'online' && entry?.resident !== true;
    if (current.state === 'dormant' || notResident && !entry?.openFailure) return ['prepare'];
    if (current.state === 'offline' && current.reason === 'open_failed' || notResident) return ['retry'];
    if (current.state === 'online' && bindingOf(bot)) return ['release'];
    return [];
  }
  function recordOf(bot: Assistant): PresenceRecord {
    const current = ledger.current(bot.key);
    return { botId: bot.key, ...(current ? { current: { state: current.state, since: current.since, ...(current.reason ? { reason: current.reason } : {}), ...(current.failure ? { failure: current.failure } : {}),
      ...(current.reasonWords ? { reasonWords: current.reasonWords } : {}), ...(current.hostId ? { hostId: current.hostId } : {}), ...(current.providerId ? { providerId: current.providerId } : {}),
      ...(current.abnormal ? { abnormal: current.abnormal } : {}), ...(current.incidentId ? { incidentId: current.incidentId } : {}) } } : {}), actions: actionsOf(bot), history: ledger.history(bot.key),
      ...((moves => moves?.length ? { moves } : {})(ports.moves?.(bot.key))), ...((firstReply => firstReply ? { firstReply } : {})(ports.firstReply?.(bot.key))) };
  }
  const botOf = (botId: string) => bots().find(bot => bot.key === botId);

  return {
    changed, stop, refresh,
    /** The bot's current presence for a bot reading its peer (`list_bots`, `read_bot`); undefined while nothing is known. */
    current(botId: string) { return ledger.current(botId); },
    record(botId: string): PresenceRecord | undefined { const bot = botOf(botId); if (!bot) return undefined; refresh(); return recordOf(bot); },
    async act(botId: string, action: PresenceAction): Promise<PresenceRecord> {
      const bot = botOf(botId);
      if (!bot) throw new BrokerError(404, 'bot_unknown', 'No such assistant on this account.');
      if (!PRESENCE_ACTIONS.includes(action)) throw new BrokerError(400, 'invalid_request', 'Unknown presence action.');
      refresh();
      const host = hostById(bot.hostId);
      if (!host || !connected(host)) throw new BrokerError(409, 'host_offline', 'The computer is not connected.');
      if (!host.presenceActions) throw new BrokerError(501, 'unsupported_command', 'Update the Controller on this computer to prepare, retry or release an assistant.');
      const state = ledger.current(bot.key)?.state;
      if (action === 'release' && state === 'working') throw new BrokerError(409, 'presence_busy', 'The assistant is in the middle of a turn. It can sleep once the turn ends.');
      if (action === 'release' && state === 'needs_you') throw new BrokerError(409, 'presence_busy', 'The assistant is waiting for you. Answer or dismiss its request first.');
      if (!actionsOf(bot).includes(action)) throw new BrokerError(409, 'presence_action_unavailable', 'That does not apply to the assistant as it is now.');
      const binding = bindingOf(bot) ?? await ports.attach(host, { providerId: bot.providerId, nativeSessionId: bot.nativeSessionId });
      if (action === 'release') ports.released?.(binding);
      ports.warm.command(host, { action, sessionKey: `${bot.providerId}:${bot.nativeSessionId}`, agentId: binding.agentId });
      return recordOf(bot);
    },
  };
}
export type PresenceService = ReturnType<typeof createPresenceService>;
