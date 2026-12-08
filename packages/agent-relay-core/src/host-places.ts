import { effectiveHostName, hostOsOf, listedHostNote, type HostOs, type HostOsFamily } from '@orchardworks/agent-remote-protocol';
/**
 * Where a bot can work: the account's Hosts that run bots, what each reports now, and the folders of its workspaces. Everything is
 * read from the Controller when asked and never stored; a Host that does not answer is listed without that part.
 */
import { isFolderRepository, isHostStatus, type FolderRepository, type HostSummary } from '@orchardworks/agent-remote-protocol';
import { placeSummary, type PlaceSummary } from './host-place-summary.js';
import { isReconnecting } from './host-reconnect.js';
import type { Host } from './broker-types.js';
import { loadOf, rankPlaces, type HostLoad } from './host-choice.js';
import type { HostSession } from './host-session.js';
import { RELAY_SOCKET_OPEN } from './transport.js';

/** Every Host is listed; only this many online Hosts are asked for their load and workspaces, and each shows at most the other two limits. */
export const PLACES_DETAIL_LIMIT = 8;
export const PLACES_WORKSPACE_LIMIT = 5;
export const PLACES_FOLDER_LIMIT = 20;

/** A Host as `list_hosts` shows it. `cpu.usage` is the share of all cores busy; `sessions` those running. `PlaceSummary` adds its aggregate resources, 15 minute trend, Controller sessions and stability, never another program's name. */
export interface HostPlace extends PlaceSummary {
  id: string; name: string; online: boolean;
  /** The Host lost its connection a moment ago and is expected back; it is not `online`, so no automatic choice picks it. */
  reconnecting?: true;
  providers: string[];
  /** The operating system the Host's Controller reported; absent for a Controller that has not reported one. */
  os?: HostOs;
  /** How much room an online Host has, from its reported memory and CPU: see `loadOf`. */
  load?: HostLoad;
  cpu?: { usage: number; cores: number }; memory?: { used: number; total: number }; sessions?: number;
  /** Each workspace root with the paths of its folders, as the page's folder picker reads them. */
  workspaces?: Array<{ path: string; folders: string[] }>;
  /** The owner's environment note for this computer, cut at `HOST_NOTE_LIST_LIMIT`; `read_host` gives the rest. It is information, never permission. */
  note?: { text: string; truncated?: true };
}

export interface HostPlaces {
  /** Every Host that runs bots, online first, the first `PLACES_DETAIL_LIMIT` online ones in detail; `os` and `provider` keep only the Hosts that match, then ordered by spare capacity (`rankPlaces`); every online Host reports its load, only the detailed ones their workspaces. */
  list(filter?: { os?: HostOsFamily; provider?: string }): Promise<HostPlace[]>;
  /** One Host as `list_hosts` shows it, with the raw summary its Controller kept, for `read_host`; undefined when no Host of the account answers to the id. */
  detail(hostId: string): Promise<{ place: HostPlace; summary?: HostSummary } | undefined>;
  /** The Host's name, or its id when no Host answers to it. */
  name(hostId: string): string;
  /** Throws, saying why, unless the Host's Controller allows this folder as a working directory. */
  assertFolder(hostId: string, providerId: string, path: string): Promise<void>;
  /**
   * What the Host's Controller answers about a folder, or about the folder a session works in (the move's folder check, `bot-migration.md`);
   * undefined when the Host is offline or gave no valid answer. The provider asked is the one named when the Host offers it, else its first.
   */
  folderRepository(hostId: string, providerId: string, where: { path: string } | { nativeSessionId: string }, request: { sources: readonly string[]; branch?: string }): Promise<FolderRepository | undefined>;
  /** Creates a folder under a workspace of the Host (the first one when `under` is not named) and returns its path; throws with the Controller's refusal. */
  createFolder(hostId: string, providerId: string, name: string, under?: string): Promise<string>;
}
export interface HostPlacesPorts {
  hosts(): readonly Host[];
  /** The clock the grace of a reconnecting Host is read with; the default is `Date.now`. */
  now?(): number;
  rpc: HostSession['rpc'];
}

const online = (host: Host) => host.ready === true && host.socket?.readyState === RELAY_SOCKET_OPEN;
const runsBots = (host: Host) => host.tasks === 1 && !host.legacyDsh;

export function createHostPlaces(ports: HostPlacesPorts): HostPlaces {
  const find = (hostId: string): Host => {
    const host = ports.hosts().find(item => item.id === hostId && runsBots(item));
    if (!host) throw new Error('No Host of this account answers to that id. List them with list_hosts.');
    if (isReconnecting(host, (ports.now ?? Date.now)())) throw new Error(`Host "${effectiveHostName(host)}" is reconnecting. Try again in a moment.`);
    if (!online(host)) throw new Error(`Host "${effectiveHostName(host)}" is offline.`);
    return host;
  };
  const ask = async (host: Host, method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; value: any }> => {
    const result = await ports.rpc(host, method, path, undefined, body === undefined ? undefined : JSON.stringify(body));
    let value: unknown; try { value = JSON.parse(result.body); } catch { value = undefined; }
    return { status: result.status, value };
  };
  const read = async <T>(work: () => Promise<T>): Promise<T | undefined> => { try { return await work(); } catch { return undefined; } };
  const query = (providerId: string, path?: string) => new URLSearchParams({ providerId, ...(path ? { path } : {}) }).toString();
  const workspacesOf = async (host: Host, providerId: string): Promise<string[]> => {
    const answer = await ask(host, 'GET', `/remote/workspaces?${query(providerId)}`);
    if (answer.status !== 200 || !Array.isArray(answer.value?.workspaces)) throw new Error('The Host did not list its workspaces.');
    return answer.value.workspaces.flatMap((workspace: { path?: unknown }) => typeof workspace.path === 'string' ? [workspace.path] : []);
  };
  async function describe(host: Host, detailed: boolean, out?: { summary?: HostSummary }): Promise<HostPlace> {
    const providers = host.providers.map(provider => provider.providerId), os = hostOsOf(host.environment), place: HostPlace = { id: host.id, name: effectiveHostName(host), online: online(host), ...(isReconnecting(host, (ports.now ?? Date.now)()) ? { reconnecting: true as const } : {}), providers, ...(os ? { os } : {}), ...(listedHostNote(host.note) ? { note: listedHostNote(host.note)! } : {}) };
    if (!place.online) return place.reconnecting ? Object.assign(place, { stability: { reconnecting: true as const } }) : place;
    const [status, roots] = await Promise.all([
      host.hostStatus ? read(async () => { const answer = await ask(host, 'GET', host.hostSummary ? '/remote/host-status?summary=1' : '/remote/host-status'); return isHostStatus(answer.value) ? answer.value : undefined; }) : undefined,
      !detailed ? undefined : read(async () => (await Promise.all(providers.map(providerId => read(() => workspacesOf(host, providerId)).then(paths => (paths ?? []).map(path => ({ providerId, path })))))).flat()),
    ]);
    if (status) {
      if (status.cpu) place.cpu = { usage: status.cpu.usage, cores: status.cpu.cores };
      if (status.memory) place.memory = { used: status.memory.used, total: status.memory.total };
      place.sessions = status.sessions.running;
      if (status.summary) { Object.assign(place, placeSummary(status.summary)); if (out) out.summary = status.summary; }
      const load = loadOf(place);
      if (load) place.load = load;
    }
    const unique = [...new Map((roots ?? []).map(root => [root.path, root])).values()].slice(0, PLACES_WORKSPACE_LIMIT);
    if (unique.length) place.workspaces = await Promise.all(unique.map(async ({ providerId, path }) => {
      const folders = await read(async () => { const answer = await ask(host, 'GET', `/remote/workspace-folders?${query(providerId, path)}`); return answer.status === 200 ? answer.value.folders as Array<{ path: string }> : []; });
      return { path, folders: (folders ?? []).slice(0, PLACES_FOLDER_LIMIT).map(folder => folder.path) };
    }));
    return place;
  }
  return {
    name: hostId => { const host = ports.hosts().find(item => item.id === hostId); return host ? effectiveHostName(host) : hostId; },
    async list(filter) {
      const hosts = ports.hosts().filter(runsBots).filter(host => (filter?.os === undefined || hostOsOf(host.environment)?.family === filter.os)
        && (filter?.provider === undefined || host.providers.some(provider => provider.providerId === filter.provider))).sort((a, b) => Number(online(b)) - Number(online(a)) || Number(isReconnecting(b, (ports.now ?? Date.now)())) - Number(isReconnecting(a, (ports.now ?? Date.now)())));
      const described = await Promise.all(hosts.map((host, index) => describe(host, index < PLACES_DETAIL_LIMIT)));
      return filter?.os !== undefined || filter?.provider !== undefined ? rankPlaces(described) : described;
    },
    async detail(hostId) {
      const host = ports.hosts().find(item => item.id === hostId && runsBots(item));
      if (!host) return undefined;
      const out: { summary?: HostSummary } = {}, place = await describe(host, false, out);
      return { place, ...(out.summary ? { summary: out.summary } : {}) };
    },
    async assertFolder(hostId, providerId, path) {
      const host = find(hostId), answer = await ask(host, 'GET', `/remote/workspace-folders?${query(providerId, path)}`);
      if (answer.status !== 200) throw new Error(`Host "${effectiveHostName(host)}" does not open ${path}: it is not a folder of its workspaces. Choose one from list_hosts or create a new one with new_folder.`);
    },
    async folderRepository(hostId, providerId, where, request) {
      const host = ports.hosts().find(item => item.id === hostId && runsBots(item));
      const provider = host?.providers.some(item => item.providerId === providerId) ? providerId : host?.providers[0]?.providerId;
      if (!host || !online(host) || !provider) return undefined;
      const search = new URLSearchParams({ providerId: provider, ...('path' in where ? { path: where.path } : { nativeSessionId: where.nativeSessionId }), ...(request.branch ? { branch: request.branch } : {}) });
      for (const source of request.sources) search.append('source', source);
      const answer = await read(() => ask(host, 'GET', `/remote/folder-repository?${search}`));
      return answer?.status === 200 && isFolderRepository(answer.value) ? answer.value : undefined;
    },
    async createFolder(hostId, providerId, name, under) {
      const host = find(hostId), parent = under ?? (await workspacesOf(host, providerId))[0];
      if (!parent) throw new Error(`Host "${effectiveHostName(host)}" has no workspace to create a folder under.`);
      const answer = await ask(host, 'POST', '/remote/workspace-folders/create', { providerId, parentPath: parent, name });
      if (answer.status !== 201 || typeof answer.value?.path !== 'string') throw new Error(`Host "${effectiveHostName(host)}" did not create ${name} under ${parent}: ${[answer.value?.message, answer.value?.error].find(text => typeof text === 'string') ?? 'refused'}`);
      return answer.value.path;
    },
  };
}
