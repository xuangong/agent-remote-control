/**
 * The bots' board archives as a store keeps them (bot-board.md K6): apart from the Relay state, in storage that a Relay without archives
 * never reads or writes. A store that keeps them writes the state without them and the archives beside it with each commit, and reads
 * both back on load. A Relay rolled back to a build without archives loads and rewrites the state alone, and the archives wait for the
 * build that knows them.
 */
import { createHash } from 'node:crypto';
import { isBoardArchive, type BoardArchive } from '@orchardworks/agent-remote-protocol';
import type { HostedRelayState } from './state.js';
import type { SavedTeam } from './team-delivery.js';

/** The archives of every account, by its namespace. */
export interface StoredBoardArchives { version: 1; accounts: Array<{ namespace: string; archives: BoardArchive[] }> }
type Tenant = HostedRelayState['tenants'][number];

const record = (value: unknown): value is Record<string, any> => value !== null && typeof value === 'object' && !Array.isArray(value);
export function validStoredBoardArchives(value: unknown): value is StoredBoardArchives {
  return record(value) && value.version === 1 && Array.isArray(value.accounts) && value.accounts.length <= 4096
    && value.accounts.every((account: unknown) => record(account) && typeof account.namespace === 'string' && account.namespace.length > 0 && Array.isArray(account.archives)
      && account.archives.every(isBoardArchive) && new Set(account.archives.map((archive: BoardArchive) => archive.botId)).size === account.archives.length)
    && new Set(value.accounts.map((account: { namespace: string }) => account.namespace)).size === value.accounts.length;
}

// A retired board with overlapping keys owns a private archive row. Retain the v1 storage shape and
// leave the original bot id for its live board. This key is never used as a bot identity by the Relay.
function archiveKey(team: SavedTeam): string {
  return team.status === 'archived'
    ? 'b_' + createHash('sha256').update(JSON.stringify(['retired-board', team.inbox!.botId, team.id])).digest('hex').slice(0, 32)
    : team.inbox!.botId;
}

// The state is frozen and a commit keeps every object it did not change, so each object without its archives is made once.
const strippedTeams = new WeakMap<SavedTeam, SavedTeam>();
const strippedLists = new WeakMap<SavedTeam[], SavedTeam[]>();
const strippedTenants = new WeakMap<Tenant, Tenant>();
function stripTeam(team: SavedTeam): SavedTeam {
  const board = team.inbox?.board;
  if (!board?.archive) return team;
  let stripped = strippedTeams.get(team);
  if (!stripped) {
    const { archive: _archive, ...rest } = board;
    strippedTeams.set(team, stripped = { ...team, inbox: { ...team.inbox!, board: rest } });
  }
  return stripped;
}
function stripTenant(tenant: Tenant): Tenant {
  const teams = tenant.broker.teams;
  if (!teams?.some(team => team.inbox?.board?.archive)) return tenant;
  let stripped = strippedTenants.get(tenant);
  if (!stripped) {
    let list = strippedLists.get(teams);
    if (!list) strippedLists.set(teams, list = teams.map(stripTeam));
    strippedTenants.set(tenant, stripped = { ...tenant, broker: { ...tenant.broker, teams: list } });
  }
  return stripped;
}

/** The state as a store writes it, every Team without its board's archive, and the archives it writes beside it. */
export function splitBoardArchives(state: HostedRelayState): { state: HostedRelayState; archives: StoredBoardArchives } {
  const accounts = state.tenants.flatMap(tenant => {
    const archives = (tenant.broker.teams ?? []).flatMap(team => team.inbox?.board?.archive?.length ? [{ botId: archiveKey(team), items: team.inbox.board.archive }] : []);
    return archives.length ? [{ namespace: tenant.namespace, archives }] : [];
  });
  if (!accounts.length) return { state, archives: { version: 1, accounts } };
  return { state: { ...state, tenants: state.tenants.map(stripTenant) }, archives: { version: 1, accounts } };
}

/**
 * The stored state with each bot's archive back on its board. An archived item still on the board, which a commit that failed between
 * its two writes leaves, is not repeated; the archive of a bot or account the state no longer has is not loaded.
 */
export function joinBoardArchives(state: unknown, stored: unknown): unknown {
  if (stored === undefined || !record(state) || !Array.isArray(state.tenants)) return state;
  if (!validStoredBoardArchives(stored)) throw new Error('Invalid stored board archives.');
  const byAccount = new Map(stored.accounts.map(account => [account.namespace, new Map(account.archives.map(archive => [archive.botId, archive.items]))]));
  return { ...state, tenants: state.tenants.map((tenant: any) => {
    const archives = record(tenant) ? byAccount.get(tenant.namespace) : undefined;
    if (!archives || !Array.isArray(tenant.broker?.teams)) return tenant;
    // A legacy split may have two boards. Attach the bot's single archive once, to the board furthest through its keys.
    const owners = new Map<string, SavedTeam>();
    for (const team of tenant.broker.teams) {
      const box = team?.inbox;
      if (!box?.board || team.status === 'archived') continue;
      const owner = owners.get(box.botId);
      if (!owner || owner.inbox!.board!.next < box.board.next) owners.set(box.botId, team);
    }
    return { ...tenant, broker: { ...tenant.broker, teams: tenant.broker.teams.map((team: any) => {
      if (!team?.inbox?.board) return team;
      const key = archiveKey(team);
      const items = archives.get(key), board = team.inbox.board;
      if (!items || (team.status !== 'archived' && owners.get(key) !== team) || !record(board) || !Array.isArray(board.items)) return team;
      const live = new Set(board.items.map((item: { key: number }) => item.key)), archive = items.filter(item => !live.has(item.key));
      return archive.length ? { ...team, inbox: { ...team.inbox, board: { ...board, archive } } } : team;
    }) } };
  }) };
}
