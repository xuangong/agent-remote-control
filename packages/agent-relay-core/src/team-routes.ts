import { inventory, changeHold } from './team-maintenance.js';
import { TeamBroker } from './teams.js';
import { isChainAction, isMoveTarget, isPresenceActionRequest, isTeamAskRequest, isTeamCreate, isTeamAction } from '@orchardworks/agent-remote-protocol';
import { SharingError } from './host-sharing.js';
import { readBody, principal, type RouteGroup } from './request-input.js';
import { json } from './http-replies.js';
import { BrokerError, type Host } from './broker-types.js';
import { type Access } from './access.js';
import { type BrokerState } from './broker-state.js';
import type { PresenceService } from './presence-service.js';
import { botThread } from './bot-thread.js';

/**
 * Team, chain and audit routes of the account.
 *
 * Contract: `createTeamRoutes` returns one function that is given each request after the Relay's common checks (available, permitted,
 * mutation allowed) and the caller's subject. It answers a `Response` when the path is one of its routes and `undefined` when it is not,
 * so the next group is tried. A failure is thrown as `BrokerError` or `SharingError` and the Relay turns it into the HTTP answer.
 * - Bot moves (owner only, `bot-migration.md`): `GET /v1/remote/bots/<botId>/move` answers the bot's `MoveStatus`, `GET …/move/check?hostId&providerId&cwd` the target folder's `MoveReadiness`; `POST` with a `MoveTarget` starts a move (or confirms the
 *   bot's proposal to that Host) and answers the status after it; a refusal is 409 with its `MoveRefusal` code, an unknown bot 404.
 * - Bot presence (owner only): `GET /v1/remote/bots/<botId>/presence` answers the bot's `PresenceRecord`; `POST .../presence/actions` takes `{ action: prepare | retry | release }` and answers the record after it (404 for a bot not on the account, 409 for an action that does not apply now, a release of a bot that is working or waiting for the person (`presence_busy`) or a computer that is not connected, 501 for a Controller that does not take commands).
 * - Bot messages (owner only, two-party threads): `GET /v1/remote/bots/<botId>/messages[?with=<botId>][&before=<cursor>][&limit=<n>]` answers a `BotThread` read
 *   from the inboxes' records (`bot-thread.ts`); a malformed query is 400, a bot without messages an empty thread.
 * - Every read and change goes through the Team broker; a route only authorizes (owner or a subject with access to the Host) and translates the broker's errors to HTTP statuses.
 *
 * Ports: access, brokerState, teams. It keeps no state of its own beyond what is said above.
 */
export interface TeamRoutesPorts {
  access: Access;
  brokerState: BrokerState;
  teams: TeamBroker;
  /** A bot's presence record and the owner's actions on its runtime; absent where the account has no bots. */
  presence?: PresenceService;
}

export function createTeamRoutes(ports: TeamRoutesPorts): RouteGroup {
  const { access, brokerState, teams, presence } = ports;
  const { hostAllowed, requireOwner, requireAccess } = access;
  return async (request, context, url, subject) => {
    const maintenance = /^\/v1\/remote\/teams\/maintenance\/([a-zA-Z0-9_-]{1,128})$/.exec(url.pathname);
    if (maintenance) {
      requireOwner(subject);
      const hostId = maintenance[1]!;
      if (!brokerState.hosts.has(hostId)) throw new BrokerError(404, 'host_unknown', 'Unknown Host.');
      if (request.method === 'GET') return json(200, inventory(brokerState, hostId));
      if (request.method !== 'POST') return json(405, { error: 'Method is not allowed.' });
      const input = await readBody(request);
      requireOwner(principal(context));
      return json(200, await changeHold(brokerState, hostId, input));
    }
    if (url.pathname === '/v1/remote/teams' || url.pathname === '/v1/remote/teams/create' || url.pathname === '/v1/remote/teams/ask' || url.pathname === '/v1/remote/teams/action') {
      requireOwner(subject);
      if (url.pathname === '/v1/remote/teams' && request.method === 'GET') {
        try {
          const visible = brokerState.teams.filter(team => hostAllowed(team.source.hostId, subject));
          const current = visible.filter(team => !team.inbox || team.status === 'active');
          // Active inboxes come first even for pages that predate board history.
          const owners = new Set(current.flatMap(team => team.inbox ? [team.inbox.botId] : []));
          const previous = visible.filter(team => team.status === 'archived' && team.inbox?.board && owners.has(team.inbox.botId));
          const snapshots = previous.map(team => {
            const view = teams.readForClient(team.id);
            return { ...view, messages: [], inbox: { botId: view.inbox!.botId, board: view.inbox!.board } };
          });
          return json(200, { teams: [...current.map(team => teams.readForClient(team.id)), ...snapshots] });
        }
        catch (error) { return json(409, { error: error instanceof Error ? error.message : 'Team request failed.' }); }
      }
      if (request.method !== 'POST') return json(405, { error: 'Method is not allowed.' });
      const input = await readBody(request); requireOwner(principal(context));
      try {
        if (url.pathname.endsWith('/create') && isTeamCreate(input)) {
          requireAccess(input.source.hostId, principal(context));
          const result = await teams.startBot(input);
          requireOwner(principal(context)); requireAccess(input.source.hostId, principal(context));
          return json(200, teams.readForClient(result.id));
        }
        if (url.pathname.endsWith('/ask') && isTeamAskRequest(input)) {
          requireAccess(input.source.hostId, principal(context));
          const result = await teams.ask(input);
          requireOwner(principal(context)); requireAccess(input.source.hostId, principal(context));
          return json(200, result);
        }
        if (url.pathname.endsWith('/action') && isTeamAction(input)) {
          const team = brokerState.teams.find(team => team.id === input.teamId);
          if (!team) return json(404, { error: 'Team not found.' });
          requireAccess(team.source.hostId, principal(context));
          const result = await teams.action(input);
          requireOwner(principal(context)); requireAccess(team.source.hostId, principal(context));
          return json(200, teams.readForClient(result.id));
        }
        return json(400, { error: 'Invalid Team request.' });
      } catch (error) { return json(409, { error: error instanceof Error ? error.message : 'Team request failed.' }); }
    }
    const botPresence = /^\/v1\/remote\/bots\/(b_[a-zA-Z0-9]{1,64})\/presence(\/actions)?$/.exec(url.pathname);
    if (botPresence) {
      requireOwner(subject);
      if (!presence) throw new BrokerError(404, 'bot_unknown', 'No such assistant on this account.');
      const botId = botPresence[1]!;
      if (!botPresence[2]) {
        if (request.method !== 'GET') return json(405, { error: 'Method is not allowed.' });
        const record = presence.record(botId);
        if (!record) throw new BrokerError(404, 'bot_unknown', 'No such assistant on this account.');
        return json(200, record);
      }
      if (request.method !== 'POST') return json(405, { error: 'Method is not allowed.' });
      const input = await readBody(request); requireOwner(principal(context));
      if (!isPresenceActionRequest(input)) throw new BrokerError(400, 'invalid_request', 'An action is prepare, retry or release.');
      return json(200, await presence.act(botId, input.action));
    }
    // What a bot and other bots said to each other, from their inboxes (owner only, two-party threads).
    const botMessages = /^\/v1\/remote\/bots\/(b_[a-zA-Z0-9]{1,64})\/messages$/.exec(url.pathname);
    if (botMessages) {
      requireOwner(subject);
      if (request.method !== 'GET') return json(405, { error: 'Method is not allowed.' });
      const other = url.searchParams.get('with') ?? undefined, before = url.searchParams.get('before') ?? undefined, limit = url.searchParams.get('limit');
      if ((other !== undefined && !/^b_[a-zA-Z0-9]{1,64}$/.test(other)) || (before !== undefined && !/^[0-9]{1,16}\.m[0-9a-f]{12}$/.test(before)) || (limit !== null && !/^[0-9]{1,3}$/.test(limit)))
        throw new BrokerError(400, 'invalid_request', 'with is a bot id, before a cursor of an earlier page, limit a number.');
      const inboxes = brokerState.teams.flatMap(team => team.inbox ? [{ botId: team.inbox.botId, ...(team.inbox.recent ? { recent: team.inbox.recent } : {}) }] : []);
      return json(200, botThread(inboxes, { botId: botMessages[1]!, ...(other ? { with: other } : {}), ...(before ? { before } : {}), ...(limit !== null ? { limit: Number(limit) } : {}) }));
    }
    // Moving a bot to another Host (owner only, `bot-migration.md`): GET reads the move, POST starts one or confirms the bot's proposal.
    const botMove = /^\/v1\/remote\/bots\/(b_[a-zA-Z0-9]{1,64})\/move(\/check)?$/.exec(url.pathname);
    if (botMove) {
      requireOwner(subject);
      if (!teams.migrations) throw new BrokerError(404, 'bot_unknown', 'Moving bots is unavailable on this Relay.');
      // The target folder's readiness for the computer, agent and folder the person picks (`moveReadiness`); read-only.
      if (botMove[2]) {
        if (request.method !== 'GET') return json(405, { error: 'Method is not allowed.' });
        const target = { hostId: url.searchParams.get('hostId'), providerId: url.searchParams.get('providerId'), cwd: url.searchParams.get('cwd') };
        if (!isMoveTarget(target)) throw new BrokerError(400, 'invalid_request', 'Name the computer, the agent and the folder the bot moves to.');
        return json(200, await teams.migrations.check(botMove[1]!, target));
      }
      if (request.method === 'GET') return json(200, teams.migrations.status(botMove[1]!));
      if (request.method !== 'POST') return json(405, { error: 'Method is not allowed.' });
      const input = await readBody(request); requireOwner(principal(context));
      if (!isMoveTarget(input)) throw new BrokerError(400, 'invalid_request', 'Name the computer, the agent and the folder the bot moves to.');
      return json(200, await teams.migrations.start(botMove[1]!, input, 'person'));
    }
    // The account's chains, newest first, with the names of the bots they reached (bots design 7).
    if (url.pathname === '/v1/remote/chains') {
      requireOwner(subject);
      return request.method === 'GET' ? json(200, teams.chainView()) : json(405, { error: 'Method is not allowed.' });
    }
    if (url.pathname === '/v1/remote/chains/action') {
      requireOwner(subject);
      if (request.method !== 'POST') return json(405, { error: 'Method is not allowed.' });
      const input = await readBody(request); requireOwner(principal(context));
      if (!isChainAction(input)) return json(400, { error: 'Invalid audit request.' });
      try { return json(200, await teams.chainAction(input)); }
      catch (error) { return json(409, { error: error instanceof Error ? error.message : 'Audit request failed.' }); }
    }
    return undefined;
  };
}
