import { isDiagnosticsBundle, isEndProcessRequest, isEndProcessResult, isEndProgramRequest, isEndProgramResult, isHostActionHistory, isHostMaintenanceRefusal, isMachineStatus, isRestartAccepted, isRestartRequest } from '@orchardworks/agent-remote-protocol';
import { readBody, principal, type RouteGroup } from './request-input.js';
import { json } from './http-replies.js';
import { BrokerError } from './broker-types.js';
import { type Access } from './access.js';
import { type HostSession } from './host-session.js';

/**
 * The five fixed maintenance actions of a Host, forwarded to its Controller: machine status, restart, end a stuck session process, end a program of the machine and a diagnostics bundle,
 * and the small history of what was done.
 *
 * Contract: `createHostMaintenanceRoutes` returns one route group, given each request after the Relay's common checks. It answers `undefined` for a path that is not
 * `/v1/remote/hosts/<id>/maintenance/(status|history|restart|end-process|end-program|diagnostics)`.
 * - Owner only. A guest is refused 403 before the Controller is asked, and the Controller's answer is withheld when the connection stopped belonging to the owner meanwhile.
 * - A Controller that did not declare `maintenance` (and, for `end-program`, `endProgram`) answers 501 `unsupported_command` before any rpc, because an older one drops its connection on an unknown path.
 * - The body of a request is the fixed shape of its action and nothing else (no command, path or signal); anything else is 400 `invalid_request`.
 * - A success that does not match its public schema, and a failure that is not a `HostMaintenanceRefusal`, are 502 `invalid_host_response`.
 * - The Relay keeps no state for these routes.
 *
 * Ports: access, rpc.
 */
export interface HostMaintenanceRoutesPorts {
  access: Access;
  rpc: HostSession['rpc'];
}

const ACTIONS = {
  status: { method: 'GET', ok: [200], valid: isMachineStatus },
  history: { method: 'GET', ok: [200], valid: isHostActionHistory },
  restart: { method: 'POST', ok: [202], valid: isRestartAccepted, request: isRestartRequest },
  'end-process': { method: 'POST', ok: [200], valid: isEndProcessResult, request: isEndProcessRequest },
  'end-program': { method: 'POST', ok: [200], valid: isEndProgramResult, request: isEndProgramRequest },
  diagnostics: { method: 'POST', ok: [200], valid: isDiagnosticsBundle, request: (value: unknown) => !!value && typeof value === 'object' && Object.keys(value).length === 0 },
} as const;

export function createHostMaintenanceRoutes(ports: HostMaintenanceRoutesPorts): RouteGroup {
  const { access, rpc } = ports;
  const { requireOwner, requireAccess, requireHost } = access;
  return async (request, context, url, subject) => {
    const match = /^\/v1\/remote\/hosts\/([^/]+)\/maintenance\/(status|history|restart|end-process|end-program|diagnostics)$/.exec(url.pathname);
    if (!match) return undefined;
    const hostId = match[1]!, name = match[2] as keyof typeof ACTIONS, action = ACTIONS[name];
    requireOwner(subject); requireAccess(hostId, subject);
    if (request.method !== action.method) return json(405, { error: 'Method is not allowed.' });
    const target = requireHost(hostId);
    // A Controller that did not offer these actions would treat the request as a protocol error and drop its connection.
    if (!target.maintenance || name === 'end-program' && !target.endProgram) throw new BrokerError(501, 'unsupported_command', 'Update this computer to use this.');
    let body: string | undefined;
    if ('request' in action) {
      const input = await readBody(request);
      if (!action.request(input)) throw new BrokerError(400, 'invalid_request', 'A maintenance action takes only its own fixed fields.');
      body = JSON.stringify(input);
    }
    // Only the two fixed flags of a status read are forwarded, never the query as the caller wrote it.
    const flags = name === 'status' ? [url.searchParams.get('record') === '1' ? 'record=1' : '', url.searchParams.get('watch') === '1' ? 'watch=1' : ''].filter(Boolean) : [];
    const record = flags.length ? `?${flags.join('&')}` : '';
    const result = await rpc(target, action.method, `/remote/maintenance/${name}${record}`, undefined, body);
    requireOwner(principal(context)); requireAccess(hostId, principal(context));
    let value: unknown;
    try { value = JSON.parse(result.body); } catch { value = undefined; }
    const accepted = (action.ok as readonly number[]).includes(result.status) ? action.valid(value) : result.status >= 400 && result.status < 500 && isHostMaintenanceRefusal(value);
    if (!accepted) throw new BrokerError(502, 'invalid_host_response', 'The Host returned an invalid maintenance answer.');
    return new Response(result.body, { status: result.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  };
}
