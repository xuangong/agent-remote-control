/**
 * Which computer a command's answer is about: `host: { id, name }` beside the session, list or Window it describes.
 *
 * Contract: the name comes from the Relay's Host list (the owner's name when set, else the machine's), asked at most once per directory
 * and only when an answer needs it. It is display data added after the Controller answered: when the list cannot be had (signed out,
 * Relay down) the Host is `{ id }` alone and the command still succeeds. A command that names no Host adds none. Ports: `ask`, which
 * answers the `host list` and `host read` commands of whichever channel the command line uses.
 */
import { hostOsOf, isHostOsFamily, isHostEnvironment, type HostOs } from '@orchardworks/agent-remote-protocol';

/** The answer shape of a command channel, as this module needs it. */
export type HostAnswer = { result: Record<string, unknown> } | { error: { code: string; message: string } };
export interface HostRef { id: string; name?: string; os?: HostOs }

/** The system of a Host entry of the Relay's list: its reported environment, or the compact `os` of a row already read. */
export function osOfEntry(entry: Record<string, unknown>): HostOs | undefined {
  const os = entry.os as Partial<HostOs> | undefined;
  if (os && isHostOsFamily(os.family) && typeof os.name === 'string' && typeof os.arch === 'string') return os as HostOs;
  return isHostEnvironment(entry.environment) ? hostOsOf(entry.environment) : undefined;
}
export type HostAsk = (command: 'list' | 'read') => Promise<HostAnswer>;
export interface HostDirectory {
  find(id: string): Promise<HostRef>;
  /** The Host of this computer's Controller, when it has one registered. */
  own(): Promise<string | undefined>;
  /** The Host of each view of a Window that is bound to a session, by view id. */
  viewHosts(window: { views: ReadonlyArray<{ id: string; binding?: { hostId: string } | null }> }): Promise<Record<string, HostRef>>;
}

export function hostDirectory(ask: HostAsk): HostDirectory {
  let names: Promise<Map<string, HostRef>> | undefined;
  const load = () => names ??= (async () => {
    const map = new Map<string, HostRef>();
    try {
      const answer = await ask('list');
      const listed = 'result' in answer && Array.isArray(answer.result.hosts) ? answer.result.hosts as Array<Record<string, unknown>> : [];
      for (const host of listed) if (typeof host.id === 'string' && typeof host.name === 'string') { const os = osOfEntry(host); map.set(host.id, { id: host.id, name: host.name, ...(os ? { os } : {}) }); }
    } catch { /* The id alone is still true. */ }
    return map;
  })();
  let own: Promise<string | undefined> | undefined;
  const find = async (id: string): Promise<HostRef> => (await load()).get(id) ?? { id };
  return {
    find,
    own: () => own ??= ask('read').then(answer => 'result' in answer ? (answer.result.host as { id?: unknown } | undefined)?.id : undefined, () => undefined).then(id => typeof id === 'string' ? id : undefined),
    async viewHosts(window) {
      const out: Record<string, HostRef> = {};
      for (const view of window.views) if (view.binding?.hostId) out[view.id] = await find(view.binding.hostId);
      return out;
    },
  };
}

const firstSegment = (address: unknown) => typeof address === 'string' && address.split('/').length >= 3 ? address.split('/')[0] : undefined;

/** A session command's result with the Host it is about. Commands that are not reads of a session or a list pass through. */
export async function withHost(request: Record<string, unknown>, result: Record<string, unknown>, hosts: HostDirectory): Promise<Record<string, unknown>> {
  const command = request.command;
  if (command !== 'read' && command !== 'inspect' && command !== 'list') return result;
  const sessions = result.sessions as Array<{ address?: unknown }> | undefined;
  const session = result.session as { address?: unknown } | undefined;
  let id = firstSegment(command === 'list' ? sessions?.[0]?.address : session?.address ?? request.target);
  if (id === undefined && typeof request.host === 'string') id = request.host;
  if (id === undefined || id === 'local' || id === 'self') {
    const named = typeof request.target === 'string' ? firstSegment(request.target) : undefined;
    id = id === undefined && named && named !== 'local' && named !== 'self' ? named : await hosts.own();
  }
  return id === undefined ? result : { ...result, host: await hosts.find(id) };
}
