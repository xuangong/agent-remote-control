import type { HostAnswer } from './host-label.js';

/** The part of a command channel that finding needs. */
export interface FindChannel { call(scope: string, request: Record<string, unknown>): Promise<HostAnswer> }

/**
 * Finds sessions across the account's Hosts by the words of their title, directory or address.
 *
 * Contract: asks the Relay's Host list, then each online Host's own `session list` (at most FIND_PAGES pages of FIND_PAGE_SIZE sessions per
 * Host, FIND_CONCURRENCY Hosts at once) and keeps a session when every word of the text is in its title, directory or address, ignoring
 * case. The answer names each session's Host. A Host that is offline, uninstalled or fails is in `unreachableHosts` with a reason, and
 * `truncated` says a Host had more sessions than were read or the limit cut the list. It never reads conversations.
 */
export const FIND_PAGES = 4;
export const FIND_PAGE_SIZE = 50;
export const FIND_CONCURRENCY = 4;
export const FIND_DEFAULT_LIMIT = 20;
export const FIND_MAX_LIMIT = 50;

type Listed = { id: string; name: string; online: boolean; uninstalled: boolean };

export async function findSessions(channel: FindChannel, text: string, limit: number): Promise<Record<string, unknown>> {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const hostList = await channel.call('host', { command: 'list' });
  if ('error' in hostList) throw Object.assign(new Error(hostList.error.message), { code: hostList.error.code });
  const hosts: Listed[] = (Array.isArray(hostList.result.hosts) ? hostList.result.hosts as Array<Record<string, unknown>> : []).filter(host => typeof host.id === 'string')
    .map(host => ({ id: String(host.id), name: typeof host.name === 'string' ? host.name : String(host.id), online: host.online === true, uninstalled: host.uninstalled === true }));
  const unreachableHosts: Array<{ id: string; name: string; reason: string }> = [];
  const readable = hosts.filter(host => {
    const reason = host.uninstalled ? 'uninstalled' : !host.online ? 'offline' : undefined;
    if (reason) unreachableHosts.push({ id: host.id, name: host.name, reason });
    return !reason;
  });
  let truncated = false;
  const matches = (session: Record<string, unknown>) => {
    const haystack = [session.title, session.cwd, session.address].filter((value): value is string => typeof value === 'string').join('\n').toLowerCase();
    return words.every(word => haystack.includes(word));
  };
  const found: Array<Record<string, unknown>> = [];
  const searchHost = async (host: Listed) => {
    const mine: Array<Record<string, unknown>> = [];
    let cursor: string | undefined;
    for (let page = 0; page < FIND_PAGES; page++) {
      const answer = await channel.call('session', { command: 'list', host: host.id, limit: FIND_PAGE_SIZE, ...(cursor ? { cursor } : {}) });
      if ('error' in answer) { unreachableHosts.push({ id: host.id, name: host.name, reason: answer.error.code }); return mine; }
      for (const session of (Array.isArray(answer.result.sessions) ? answer.result.sessions : []) as Array<Record<string, unknown>>) if (matches(session)) mine.push({ ...session, host: { id: host.id, name: host.name } });
      cursor = typeof answer.result.nextCursor === 'string' ? answer.result.nextCursor : undefined;
      if (!cursor) return mine;
      if (mine.length >= limit) break;
    }
    if (cursor) truncated = true;
    return mine;
  };
  for (let at = 0; at < readable.length; at += FIND_CONCURRENCY) {
    const results = await Promise.all(readable.slice(at, at + FIND_CONCURRENCY).map(host => searchHost(host).catch(error => {
      const code = (error as { code?: unknown } | null)?.code;
      unreachableHosts.push({ id: host.id, name: host.name, reason: typeof code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : 'unreachable' });
      return [] as Array<Record<string, unknown>>;
    })));
    found.push(...results.flat());
  }
  found.sort((left, right) => Date.parse(String(right.updatedAt)) - Date.parse(String(left.updatedAt)) || String(left.address).localeCompare(String(right.address)));
  if (found.length > limit) truncated = true;
  const order = new Map(hosts.map((host, index) => [host.id, index]));
  unreachableHosts.sort((left, right) => order.get(left.id)! - order.get(right.id)!);
  return { query: text, sessions: found.slice(0, limit), unreachableHosts, ...(truncated ? { truncated: true } : {}) };
}
