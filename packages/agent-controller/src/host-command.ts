import { readFile, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { HOST_NAME_LIMIT, normalizeHostName, normalizeHostNote } from '@orchardworks/agent-remote-protocol';
import { isAbsolute, join, resolve } from 'node:path';
import { commandChannel, type CommandAnswer, type ManagementAccess } from './command-client.js';
import { CliError, EXIT_OK, operationId, operationUuid, parseOptions, printError, printResult, usage } from './command-output.js';
import { isHostOsFamily, type HostOsFamily } from '@orchardworks/agent-remote-protocol';
import { osOfEntry } from './host-label.js';
import { relayError, relayRequest, type CliCredentials } from './relay-client.js';

const help = `Usage: agent-remote-controller host <command>

A Host is named with --host ID (see host list); without it, the command is about this computer's Host.
Output, exit codes and --operation-id work as for session commands (session --help).

  host list [--os macos|linux|windows] [--full]
  host read [--host H]
  host providers [--host H]
  host providers set <provider> --enabled true|false [--host H]
  host providers path <provider> <absolute-path|auto> [--host H]
  host workspaces [--host H] [--provider P] [--path DIR]
  host workspaces create <parent-dir> <name> [--host H] [--provider P]
  host tunnel [status | start --accept-license | stop] [--host H]
  host previews [--host H]
  host previews renew|remove <preview-id> [--host H]
  host update [--host H] [--version X.Y.Z]
  host stop-sessions [--host H]
  host rename <name> [--host H]
  host rename --clear [--host H]
  host note [--host H]
  host note set <text>|--file F [--why REASON] [--host H]
  host status [--host H]
  host team-status  (local owner only, Team delivery and accounting metadata)
  host restart [--host H] [--wait] [--operation-id ID]
  host end-process <session-address|pid> [--host H]
  host end-program <group-id> [--host H]
  host diagnostics [--host H] [--out FILE]
  host incidents [list] [--host H]
  host incidents read <incident-id> [--host H]
  host incidents stats [--host H]

status, restart, end-process, end-program and diagnostics are fixed maintenance actions; none runs a command you give it. status reads load, memory, disk and the processes the Controller started.
restart restarts the Controller through its service manager (refused when it runs in the foreground); --wait reports when it is back. end-process ends only a native process this
Controller started and still tracks, by its pid or its session address, then releases the session. end-program ends every process of one program of the machine, named by
the group id (the program's key in the programs of host status), first by asking it to stop and then by force; it refuses the system, the Controller's own processes and another user's, and
unsaved work in that program may be lost. diagnostics writes a zip of logs, incidents, status and an allow-listed config
(no conversation, token, key or environment value). An older Controller answers "Update this computer to use this".

host list, rename, note, previews and update ask the Relay, so they need agent-remote-controller login. rename sets the name the owner gives a computer (shown on every
page and in every command; the Controller never overwrites it; --clear goes back to the name the machine reports). note shows the environment note of a computer (a short guide for
choosing an agent and a folder: information only, never permission) with who last edited it and, for the owner, the last 20 edits; note set replaces it with the text or the file
(at most 2000 characters; a key, token or password is refused; empty text clears it). The Relay keeps it; the Controller never overwrites it. Without --host, host incidents list covers every Host
(each row carries host { id, name }; Hosts that are offline or fail are in unreachableHosts) and host incidents read finds the incident on any Host. host incidents are read-only; "read" adds the Relay's leg of the
request when you are signed in.
`;

export type HostResponse = { status: number; data: any };
/** How a host command reaches a Host: its own routes, what it says of itself, and the Relay's account routes. */
export interface HostAccess {
  /** The Host's ID; undefined when this computer's Host is not registered yet. */
  id(): Promise<string | undefined>;
  /** A Host route, by its path under /remote/ (or under /v1/remote/hosts/<id>/ at the Relay). */
  host(method: 'GET' | 'POST', path: string, body?: unknown): Promise<HostResponse>;
  describe(): Promise<Record<string, unknown>>;
  /** A request to the Relay as the signed-in owner. */
  relay(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<HostResponse>;
}

/** Builds the request a host command sends; the Controller or the Relay checks it again. */
export function hostRequest(args: readonly string[]): Record<string, unknown> {
  const [command, ...rest] = args;
  const { positional, options } = parseOptions(rest, { host: 'value', os: 'value', full: 'flag', enabled: 'value', provider: 'value', path: 'value', 'accept-license': 'flag', version: 'value', 'operation-id': 'value', clear: 'flag', wait: 'flag', out: 'value', why: 'value', file: 'value' });
  const host = options.get('host');
  const allow = (...names: string[]) => { for (const name of options.keys()) if (name !== 'host' && !names.includes(name)) usage(`--${name} does not apply to host ${command}.`); };
  const extra = (count: number) => { if (positional.length > count) usage(`Unexpected argument: ${positional[count]}.`); };
  const defined = (value: Record<string, unknown>) => Object.fromEntries(Object.entries({ host, ...value }).filter(([, item]) => item !== undefined));
  switch (command) {
    case 'list': {
      allow('os', 'full'); extra(0); if (host) usage('host list lists every Host.');
      const os = options.get('os');
      if (os !== undefined && !isHostOsFamily(os)) usage('--os is macos, linux or windows.');
      return { command, ...(os ? { os } : {}), ...(options.has('full') ? { full: true } : {}) };
    }
    case 'read': case 'stop-sessions': allow(...(command === 'stop-sessions' ? ['operation-id'] : [])); extra(0);
      return defined({ command, ...(command === 'stop-sessions' ? { operationId: operationUuid(operationId(options.get('operation-id'))) } : {}) });
    case 'providers': {
      if (!positional.length) { allow(); return defined({ command }); }
      if (positional[0] === 'path') {
        allow(); extra(3);
        const path = positional[2] ?? usage('Give an absolute path, or auto.');
        return defined({ command, action: 'path', providerId: positional[1] ?? usage('Name the provider.'), path: path === 'auto' ? null : path });
      }
      allow('enabled'); extra(2);
      if (positional[0] !== 'set') usage('Use host providers, host providers set <provider> --enabled true|false, or host providers path <provider> <absolute-path|auto>.');
      const enabled = options.get('enabled');
      if (enabled !== 'true' && enabled !== 'false') usage('--enabled is true or false.');
      return defined({ command, action: 'set', providerId: positional[1] ?? usage('Name the provider.'), enabled: enabled === 'true' });
    }
    case 'workspaces': {
      if (!positional.length) { allow('provider', 'path'); return defined({ command, providerId: options.get('provider'), path: options.get('path') }); }
      allow('provider'); extra(3);
      if (positional[0] !== 'create' || !positional[1] || !positional[2]) usage('Use host workspaces create <parent-dir> <name>.');
      return defined({ command, action: 'create', providerId: options.get('provider'), parentPath: positional[1], name: positional[2] });
    }
    case 'tunnel': {
      const action = positional[0] ?? 'status';
      extra(1); allow(...(action === 'start' ? ['accept-license'] : []));
      if (!['status', 'start', 'stop'].includes(action)) usage('Use host tunnel status, start or stop.');
      if (action === 'start' && !options.has('accept-license')) usage('Starting a tunnel accepts the VS Code Server license terms; add --accept-license.');
      return defined({ command, action });
    }
    case 'previews': {
      if (!positional.length) { allow(); return defined({ command }); }
      allow(); extra(2);
      if (positional[0] !== 'renew' && positional[0] !== 'remove') usage('Use host previews, or host previews renew|remove <preview-id>.');
      return defined({ command, action: positional[0], previewId: positional[1] ?? usage('Name the preview.') });
    }
    case 'incidents': {
      allow(); const action = positional[0] ?? 'list';
      if (action === 'read') { extra(2); return defined({ command, action, incidentId: incidentId(positional[1] ?? usage('Name the incident (host incidents list).')), ...(host === undefined ? { allHosts: true } : {}) }); }
      if (action !== 'list' && action !== 'stats') usage('Use host incidents [list], host incidents read <incident-id> or host incidents stats.');
      extra(1); return defined({ command, action, ...(host === undefined && action !== 'stats' ? { allHosts: true } : {}) });
    }
    case 'rename': {
      allow('clear'); extra(1);
      if (options.has('clear')) { if (positional.length) usage('Give a name, or --clear, not both.'); return defined({ command, name: null }); }
      const given = positional[0] ?? usage('Give the name, or --clear to use the name the computer reports.');
      return defined({ command, name: normalizeHostName(given) ?? usage(`A name is 1 to ${HOST_NAME_LIMIT} characters.`) });
    }
    case 'note': {
      if (!positional.length) { allow(); return defined({ command }); }
      allow('why', 'file'); extra(options.has('file') ? 1 : 2);
      if (positional[0] !== 'set') usage('Use host note, or host note set <text>|--file F.');
      const text = positional[1];
      if (options.has('file') === (text !== undefined)) usage('Give the note as text or with --file, not both.');
      if (text !== undefined) { const checked = normalizeHostNote(text); if (!checked.ok) usage(checked.message); }
      return defined({ command, action: 'set', ...(text !== undefined ? { text } : { file: options.get('file') }), ...(options.has('why') ? { why: options.get('why') } : {}) });
    }
    case 'team-status': allow(); extra(0); if (host) usage('Team status is local to this computer.'); return { command };
    case 'status': allow(); extra(0); return defined({ command });
    case 'restart': allow('operation-id', 'wait'); extra(0);
      return defined({ command, operationId: operationUuid(operationId(options.get('operation-id'))), ...(options.has('wait') ? { wait: true } : {}) });
    case 'end-process': {
      allow(); extra(1);
      const target = positional[0] ?? usage('Name a session address or a pid.');
      if (/^\d+$/.test(target)) { const pid = Number(target); if (pid < 1 || pid > 4_194_304) usage('That is not a process id.'); return defined({ command, pid }); }
      if (!/^[^/\s]+\/[^/\s]+\/[^/\s]+$/.test(target)) usage('Name a session address (<host>/<provider>/<session>) or a pid.');
      return defined({ command, address: target });
    }
    case 'end-program': {
      allow(); extra(1);
      const group = positional[0] ?? usage('Name a program group id (the key of a program in host status).');
      if (!/^a[0-9a-f]{8}$/.test(group)) usage('A program group id is the key of a program in host status, like a3f9c2d10.');
      return defined({ command, group });
    }
    case 'diagnostics': allow('out'); extra(0); return defined({ command, ...(options.has('out') ? { out: options.get('out') } : {}) });
    case 'update': allow('version', 'operation-id'); extra(0);
      return defined({ command, version: options.get('version'), ...(options.has('version') ? { operationId: operationUuid(operationId(options.get('operation-id'))) } : {}) });
  }
  return usage(`Unknown host command: ${command ?? ''}. Run agent-remote-controller host --help.`);
}

const answered = ({ status, data }: HostResponse): CommandAnswer => {
  if (status >= 200 && status < 300) return { result: data && typeof data === 'object' && !Array.isArray(data) ? data : { value: data } };
  const error = relayError(status, data);
  return { error: { code: status === 409 && error.code === 'request_rejected' ? 'conflict' : error.code, message: error.message } };
};
/** One row per Host, or with `full` the Relay's records; `os` keeps only the Hosts that run that system. */
function hostList(response: HostResponse, request: Record<string, unknown>): CommandAnswer {
  if (response.status < 200 || response.status >= 300 || !Array.isArray(response.data?.hosts)) return answered(response);
  const family = request.os as HostOsFamily | undefined;
  const hosts = (response.data.hosts as Array<Record<string, unknown>>).filter(host => family === undefined || osOfEntry(host)?.family === family);
  if (request.full === true) return { result: { ...response.data, hosts } };
  return { result: { hosts: hosts.map(host => {
    const os = osOfEntry(host), version = (host.controller as { version?: unknown } | undefined)?.version;
    return { id: host.id, name: host.name, ...(host.nameSet === true && typeof host.machineName === 'string' ? { machineName: host.machineName } : {}),
      online: host.online === true, ...(host.uninstalled === true ? { uninstalled: true } : {}), ...(os ? { os } : {}), ...(typeof version === 'string' ? { controller: version } : {}),
      providers: Array.isArray(host.providers) ? (host.providers as Array<{ providerId?: unknown }>).flatMap(provider => typeof provider.providerId === 'string' ? [provider.providerId] : []) : [] };
  }) } };
}
const incidentId = (value: string) => /^inc-[a-z0-9-]{8,60}$/.test(value) ? value : usage('The incident ID is invalid.');
const safeId = (value: string) => /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : usage('The preview ID is invalid.');

export async function dispatchHostRequest(request: unknown, caller: 'owner' | 'session', hostId: string | undefined, options: HostAccess & {
  teamStatus(): Promise<Record<string, unknown> | undefined>;
  forwardCommand?(scope: string, hostId: string, request: Record<string, unknown>): Promise<CommandAnswer>;
}): Promise<CommandAnswer> {
  if (!request || typeof request !== 'object' || Array.isArray(request)) return { error: { code: 'invalid_request', message: 'The host command is invalid.' } };
  const command = request as Record<string, unknown>;
  if (command.command === 'team-status') {
    if (caller !== 'owner' || command.host !== undefined) return { error: { code: 'forbidden', message: 'Team status requires the local owner.' } };
    const status = await options.teamStatus();
    return status ? { result: { hostId, ...status } } : { error: { code: 'unsupported_configuration', message: 'Team runtime unavailable.' } };
  }
  // Choosing the program a coding agent runs is the owner's decision; a session's shell must not make it, here or on another Host.
  if (caller === 'session' && command.command === 'providers' && command.action === 'path') return { error: { code: 'forbidden', message: 'Only the owner can choose the executable of a coding agent, not a session.' } };
  // A note edit made from the command line is the person's; a session records what it learned with update_host_note, under its own name.
  if (caller === 'session' && command.command === 'note' && command.action === 'set') return { error: { code: 'forbidden', message: 'Only the owner can set a Host note from the command line; a session writes it with the update_host_note tool.' } };
  const named = typeof command.host === 'string' && !['self', 'local', hostId].includes(command.host) ? command.host : undefined;
  // Only the Relay keeps the account's Hosts; another Host is reached through it.
  if (named || command.command === 'list') {
    if (!options.forwardCommand) return { error: { code: 'host_unreachable', message: 'Other Hosts are reachable through the Relay only.' } };
    return options.forwardCommand('host', named ?? '', command);
  }
  return runHostRequest(command, options);
}

/** Answers one host command over the access it is given; both the Controller and a command line without one use it. */
export async function runHostRequest(request: Record<string, unknown>, access: HostAccess): Promise<CommandAnswer> {
  try {
    const hostPath = async () => `/v1/remote/hosts/${encodeURIComponent(await access.id() ?? fail('host_unregistered', 'This Host is not registered with the Relay yet.'))}`;
    const provider = async () => {
      if (typeof request.providerId === 'string') return request.providerId;
      const providers = (await access.describe()).providers as Array<{ providerId: string }> | undefined;
      return providers?.[0]?.providerId ?? fail('unsupported_configuration', 'The Host has no provider.');
    };
    switch (request.command) {
      case 'list': return hostList(await access.relay('GET', '/v1/remote/hosts'), request);
      case 'read': return { result: { host: await access.describe() } };
      case 'providers': {
        if (request.action !== 'set' && request.action !== 'path') return answered(await access.host('GET', 'provider-settings'));
        const current = await access.host('GET', 'provider-settings');
        if (current.status !== 200) return answered(current);
        if (request.action === 'path') return answered(await access.host('POST', 'provider-executable', { providerId: request.providerId, path: request.path, revision: current.data.revision }));
        return answered(await access.host('POST', 'provider-settings', { providerId: request.providerId, enabled: request.enabled, revision: current.data.revision }));
      }
      case 'workspaces': {
        const providerId = await provider();
        if (request.action === 'create') return answered(await access.host('POST', 'workspace-folders/create', { providerId, parentPath: request.parentPath, name: request.name }));
        const workspaces = await access.host('GET', `workspaces?${new URLSearchParams({ providerId })}`);
        if (workspaces.status !== 200 || typeof request.path !== 'string') return answered(workspaces);
        const folders = await access.host('GET', `workspace-folders?${new URLSearchParams({ providerId, path: request.path })}`);
        return folders.status === 200 ? { result: { ...workspaces.data, folders: folders.data } } : answered(folders);
      }
      case 'tunnel': return answered(request.action === 'status' ? await access.host('GET', 'vscode-tunnel')
        : await access.host('POST', `vscode-tunnel/${request.action}`, request.action === 'start' ? { acceptLicense: true } : {}));
      case 'previews': {
        const path = `${await hostPath()}/previews`;
        if (request.action === undefined) return answered(await access.relay('GET', path));
        return answered(await access.relay('POST', `${path}/${safeId(String(request.previewId))}/${request.action === 'renew' ? 'renew' : 'unregister'}`, {}));
      }
      case 'update': {
        const path = `${await hostPath()}/controller-update`;
        if (typeof request.version === 'string') return answered(await access.relay('POST', path, { version: request.version, operationId: request.operationId }));
        const [status, release] = await Promise.all([access.relay('GET', path), access.relay('GET', '/v1/remote/controller-release')]);
        if (status.status !== 200) return answered(status);
        return release.status === 200 ? { result: { status: status.data, release: release.data.release ?? null } } : answered(release);
      }
      case 'rename': {
        const { status, data } = await access.relay('PUT', `${await hostPath()}/name`, { name: request.name });
        return status >= 200 && status < 300 ? { result: { host: { id: data.id, name: data.name, ...(data.machineName === undefined ? {} : { machineName: data.machineName }), nameSet: data.nameSet === true } } } : answered({ status, data });
      }
      case 'note': {
        const path = `${await hostPath()}/note`, { status, data } = request.action === 'set'
          ? await access.relay('PUT', path, { text: request.text, ...(typeof request.why === 'string' ? { why: request.why } : {}) }) : await access.relay('GET', path);
        if (status < 200 || status >= 300) return answered({ status, data });
        const { id, ...rest } = data;
        return { result: { host: { id }, ...rest } };
      }
      case 'incidents': {
        if (request.allHosts === true && request.action !== 'stats') {
          const everywhere = await acrossHosts(request, access);
          if (everywhere) return everywhere;
        }
        if (request.action === 'stats') return answered(await access.host('GET', 'incidents/stats'));
        if (request.action !== 'read') return answered(await access.host('GET', 'incidents'));
        const record = await access.host('GET', `incidents/${incidentId(String(request.incidentId))}`);
        if (record.status !== 200) return answered(record);
        return { result: await withRelayLeg(record.data, `${await hostPath()}/request-legs/`, access) };
      }
      case 'status': return answered(await access.host('GET', 'maintenance/status?record=1'));
      case 'restart': return answered(await access.host('POST', 'maintenance/restart', { operationId: request.operationId }));
      case 'end-process': return answered(await access.host('POST', 'maintenance/end-process', typeof request.pid === 'number' ? { pid: request.pid } : { address: request.address }));
      case 'end-program': return answered(await access.host('POST', 'maintenance/end-program', { group: request.group }));
      case 'diagnostics': return answered(await access.host('POST', 'maintenance/diagnostics', {}));
      case 'stop-sessions': return answered(await access.host('POST', 'stop', { operationId: request.operationId }));
    }
    return { error: { code: 'invalid_request', message: 'Unknown host command.' } };
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return { error: { code: typeof code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : 'command_failed', message: error instanceof Error ? error.message : 'The host command failed.' } };
  }
}
function fail(code: string, message: string): never { throw new CliError(code, message); }

/** The Relay's leg of the same request, when the Relay can be asked and knows it. */
async function withRelayLeg(record: Record<string, any>, legPath: string, access: HostAccess): Promise<Record<string, unknown>> {
  const requestId = typeof record.requestId === 'string' ? record.requestId : undefined;
  const leg = requestId ? await access.relay('GET', `${legPath}${encodeURIComponent(requestId)}`).catch(() => undefined) : undefined;
  return { controller: record, relay: leg?.status === 200 ? leg.data : null,
    ...(requestId && leg?.status !== 200 ? { relayNote: 'The Relay has no leg for this request, or you are not signed in to it.' } : {}) };
}

interface ListedHost { id: string; name: string; online: boolean; incidents: boolean; uninstalled: boolean }
/** The account's Hosts as the Relay lists them, or undefined when the Relay cannot be asked (not signed in, unreachable). */
async function accountHosts(access: HostAccess): Promise<ListedHost[] | undefined> {
  try {
    const listed = await access.relay('GET', '/v1/remote/hosts');
    if (listed.status !== 200 || !Array.isArray(listed.data?.hosts)) return undefined;
    return (listed.data.hosts as Array<Record<string, unknown>>).filter(host => typeof host.id === 'string').map(host => ({ id: String(host.id), name: typeof host.name === 'string' ? host.name : String(host.id),
      online: host.online === true, incidents: host.incidents === true, uninstalled: host.uninstalled === true }));
  } catch { return undefined; }
}
const FAN_OUT = 4;
async function inBatches<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let at = 0; at < items.length; at += FAN_OUT) results.push(...await Promise.all(items.slice(at, at + FAN_OUT).map(work)));
  return results;
}

/**
 * Incidents on every Host: this Host's own through its route, the others through the Relay, at most FAN_OUT at once. A Host that is
 * offline, uninstalled, too old or failing is named in `unreachableHosts` with a reason. Undefined when the Relay cannot be asked, so the
 * caller answers for this Host alone.
 */
async function acrossHosts(request: Record<string, unknown>, access: HostAccess): Promise<CommandAnswer | undefined> {
  const hosts = await accountHosts(access);
  if (!hosts) return undefined;
  const own = await access.id();
  const unreachableHosts: Array<{ id: string; name: string; reason: string }> = [];
  const readable = hosts.filter(host => {
    const reason = host.uninstalled ? 'uninstalled' : !host.online ? 'offline' : !host.incidents ? 'unsupported' : undefined;
    if (reason) unreachableHosts.push({ id: host.id, name: host.name, reason });
    return !reason;
  });
  const ask = (host: ListedHost, path: string) => host.id === own ? access.host('GET', path) : access.relay('GET', `/v1/remote/hosts/${encodeURIComponent(host.id)}/${path}`);
  const failed = (host: ListedHost, reason: string) => { unreachableHosts.push({ id: host.id, name: host.name, reason }); };
  const reasonOf = (error: unknown) => { const code = (error as { code?: unknown } | null)?.code; return typeof code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : 'unreachable'; };
  if (request.action === 'read') {
    const id = incidentId(String(request.incidentId));
    const ordered = [...readable.filter(host => host.id === own), ...readable.filter(host => host.id !== own)];
    for (const host of ordered) {
      let answer: HostResponse;
      try { answer = await ask(host, `incidents/${id}`); } catch (error) { failed(host, reasonOf(error)); continue; }
      if (answer.status === 200) return { result: { ...await withRelayLeg(answer.data, `/v1/remote/hosts/${encodeURIComponent(host.id)}/request-legs/`, access), host: { id: host.id, name: host.name } } };
      if (answer.status !== 404) failed(host, relayError(answer.status, answer.data).code);
    }
    return { error: { code: 'incident_unknown', message: `No Host has this incident. Tried: ${ordered.map(host => `${host.name} (${host.id})`).join(', ') || 'none'}. Pass --host to ask one Host.` } };
  }
  const rows = (await inBatches(readable, async (host): Promise<Array<Record<string, unknown>>> => {
    try {
      const answer = await ask(host, 'incidents');
      if (answer.status !== 200 || !Array.isArray(answer.data?.incidents)) { failed(host, answer.status === 200 ? 'invalid_answer' : relayError(answer.status, answer.data).code); return []; }
      return (answer.data.incidents as Array<Record<string, unknown>>).map(row => ({ ...row, host: { id: host.id, name: host.name } }));
    } catch (error) { failed(host, reasonOf(error)); return []; }
  })).flat().sort((left, right) => Number(right.capturedAt ?? 0) - Number(left.capturedAt ?? 0));
  const order = new Map(hosts.map((host, index) => [host.id, index]));
  unreachableHosts.sort((left, right) => order.get(left.id)! - order.get(right.id)!);
  return { result: { incidents: rows, unreachableHosts } };
}

/** A Host reached through the Relay, by a command line without a Controller or a Controller naming another Host. */
export function relayHostAccess(credentials: CliCredentials, hostId: string, fetcher: typeof fetch = fetch): HostAccess {
  const relay = (method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => relayRequest(credentials, method, path, body, fetcher);
  return {
    id: async () => hostId,
    host: (method, path, body) => relay(method, `/v1/remote/hosts/${encodeURIComponent(hostId)}/${path}`, body),
    relay,
    async describe() {
      const listed = await relay('GET', '/v1/remote/hosts');
      if (listed.status !== 200) throw relayError(listed.status, listed.data);
      const host = (listed.data.hosts as Array<Record<string, unknown>> | undefined)?.find(value => value.id === hostId);
      return host ?? fail('host_not_found', 'No such Host on your account.');
    },
  };
}

/** Polls a Host's status until its Controller reports a start later than `startedAt`, which means the restart is done. */
export async function waitForRestart(readStatus: () => Promise<{ controller?: { startedAt?: number } } | undefined>, startedAt: number,
  options: { now(): number; sleep(ms: number): Promise<void>; timeoutMs: number; pollMs: number }): Promise<{ back: true; startedAt: number } | { back: false }> {
  const until = options.now() + options.timeoutMs;
  while (true) {
    const status = await readStatus().catch(() => undefined);
    const next = status?.controller?.startedAt;
    if (next !== undefined && next > startedAt) return { back: true, startedAt: next };
    if (options.now() >= until) return { back: false };
    await options.sleep(options.pollMs);
  }
}

/** Writes a diagnostics bundle the Host answered with, to `out` or its own file name in `directory`; the zip is never printed. */
export async function saveBundle(bundle: { filename: string; bytes: number; zipBase64: string; shortened: string[] }, out: string | undefined,
  write: (file: string, data: Buffer) => Promise<void>, directory: string): Promise<{ file: string; bytes: number; shortened: string[] }> {
  const file = out ? (isAbsolute(out) ? out : resolve(directory, out)) : join(directory, bundle.filename);
  const data = Buffer.from(bundle.zipBase64, 'base64');
  await write(file, data);
  return { file, bytes: data.length, shortened: bundle.shortened };
}

/** The text of a note file, checked against the limit before anything is sent. */
export async function noteFromFile(file: string, read: (path: string) => Promise<string> = path => readFile(path, 'utf8')): Promise<string> {
  const raw = await read(file).catch(() => usage(`Cannot read ${file}.`));
  const checked = normalizeHostNote(raw);
  if (!checked.ok) usage(checked.message);
  return raw;
}

export async function runHostCommand(args: readonly string[], env: NodeJS.ProcessEnv, write: (text: string) => void,
  management: () => Promise<ManagementAccess | undefined> = async () => undefined, connect: typeof createConnection = createConnection,
  credentials: () => Promise<CliCredentials | undefined> = async () => undefined): Promise<number> {
  if (!args.length || ['help', '--help', '-h'].includes(args[0]!)) { write(help); return args.length ? EXIT_OK : 2; }
  try {
    const { out, wait, file, ...request } = hostRequest(args) as Record<string, unknown> & { out?: string; wait?: true; file?: string };
    if (request.command === 'note' && file !== undefined) {
      request.text = await noteFromFile(file);
    }
    const channel = await commandChannel(env, management, connect, credentials);
    const answer = await channel.call('host', request);
    if ('error' in answer) throw new CliError(answer.error.code, answer.error.message);
    let result = answer.result as any;
    if (request.command === 'diagnostics') result = await saveBundle(result, out, (file, data) => writeFile(file, data, { mode: 0o600, flag: 'wx' }), process.cwd());
    if (request.command === 'restart' && wait && typeof result?.startedAt === 'number') {
      const status = async () => { const read = await channel.call('host', { command: 'status', ...(request.host ? { host: request.host } : {}) }); return 'error' in read ? undefined : read.result as { controller?: { startedAt?: number } }; };
      result = { ...result, ...await waitForRestart(status, result.startedAt, { now: Date.now, sleep: ms => new Promise(done => setTimeout(done, ms)), timeoutMs: 120_000, pollMs: 3_000 }) };
    }
    return printResult(write, result);
  } catch (error) {
    return printError(write, error);
  }
}
