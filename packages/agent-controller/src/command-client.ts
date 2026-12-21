import { createInterface } from 'node:readline/promises';
import { needsLocalOwner, ownerMessage } from './local-owner.js';
import { createConnection } from 'node:net';
import { CliError } from './command-output.js';
import { relayHostAccess, runHostRequest } from './host-command.js';
import { relayError, relayRequest, type CliCredentials } from './relay-client.js';
import { SESSION_SOCKET_VARIABLE, SESSION_TOKEN_VARIABLE } from './session-callers.js';

/** A command's answer: its result, or an error with a stable code. */
export type CommandAnswer = { result: Record<string, unknown> } | { error: { code: string; message: string } };

/** The running Controller's management socket and token, readable only by the local user who owns the Host. */
export interface ManagementAccess { socket: string; token: string }

/**
 * Where a resource command goes. A session's shell asks its Controller as that session; an ordinary terminal asks the
 * local Controller as the Host owner. Either Controller sends what names another Host there through the Relay.
 */
export interface CommandChannel { readonly caller: 'session' | 'owner'; call(scope: string, request: Record<string, unknown>): Promise<CommandAnswer> }

/**
 * A session's shell asks its Controller; an ordinary terminal asks the local Controller as the Host owner; a computer
 * without a running Controller asks the Relay directly with the command line's own session (agent-remote-controller login).
 */
export async function commandChannel(env: NodeJS.ProcessEnv, management: () => Promise<ManagementAccess | undefined>,
  connect: typeof createConnection = createConnection, credentials: () => Promise<CliCredentials | undefined> = async () => undefined, fetcher: typeof fetch = fetch): Promise<CommandChannel> {
  const token = env[SESSION_TOKEN_VARIABLE], socket = env[SESSION_SOCKET_VARIABLE];
  if (token && socket) return { caller: 'session', call: (scope, request) => answer(socketCall(socket, { scope, ...request, token }, connect)) };
  if (token !== undefined || socket !== undefined) throw new CliError('no_identity', 'Incomplete session identity.');
  const access = await management().catch(() => undefined);
  if (access) return { caller: 'owner', call: (scope, request) => localCommand(scope, request,
    payload => answer(socketCall(access.socket, { ...payload, token: access.token }, connect)), promptOwner) };
  const signedIn = await credentials();
  if (signedIn) return { caller: 'owner', call: (scope, request) => relayCall(signedIn, scope, request, fetcher) };
  throw new CliError('no_identity', 'Run this in a session Agent Remote Control manages, on a computer whose Controller is running, or after agent-remote-controller login.');
}

async function promptOwner(message: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw new CliError('forbidden', 'Local owner approval requires an interactive terminal.');
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return (await terminal.question(`Sign this exact line on your trusted device:\n${message}\nEd25519 signature (base64): `, { signal: AbortSignal.timeout(120_000) })).trim();
  } finally { terminal.close(); }
}

export async function localCommand(action: string, request: Record<string, unknown>,
  send: (payload: Record<string, unknown>) => Promise<CommandAnswer>, approve: (message: string) => Promise<string>): Promise<CommandAnswer> {
  if (action !== 'host' || !needsLocalOwner(request)) return send({ action, request });
  const challenge = await send({ action: 'owner-challenge' });
  if ('error' in challenge) return challenge;
  const { installationId, nonce } = challenge.result;
  if (typeof installationId !== 'string' || typeof nonce !== 'string') throw new CliError('forbidden', 'Invalid local owner challenge.');
  const signature = await approve(ownerMessage(installationId, nonce, request));
  return send({ action, request, nonce, signature });
}

/** The Host a command names: the --host option, or the Host of the session it names. */
export function commandHost(request: Record<string, unknown>): string | undefined {
  if (typeof request.host === 'string') return request.host;
  for (const field of ['target', 'session'] as const) {
    const value = request[field];
    if (typeof value === 'string' && value.split('/').length >= 3) return value.split('/')[0];
  }
  return undefined;
}

/** Sends a resource command through the Relay to the Host it names. */
export async function relayCall(credentials: CliCredentials, scope: string, request: Record<string, unknown>, fetcher: typeof fetch = fetch,
  hostId = commandHost(request)): Promise<CommandAnswer> {
  if (scope !== 'session' && scope !== 'host') return { error: { code: 'invalid_request', message: `Unknown command group: ${scope}.` } };
  if (!hostId || hostId === 'local' || hostId === 'self') {
    if (scope === 'host' && (request.command === 'list' || request.command === 'incidents' && request.allHosts === true)) return runHostRequest(request, relayHostAccess(credentials, '', fetcher));
    return { error: { code: 'invalid_request', message: `Without a running Controller here, name the Host: ${scope === 'host' ? 'give --host' : 'give a full session address or --host'}.` } };
  }
  if (scope === 'host') return runHostRequest(request, relayHostAccess(credentials, hostId, fetcher));
  const { status, data } = await relayRequest(credentials, 'POST', `/v1/remote/hosts/${encodeURIComponent(hostId)}/session/call`, { request }, fetcher);
  if (status !== 200) { const error = relayError(status, data); return { error: { code: error.code, message: error.message } }; }
  return answer(Promise.resolve(data));
}

async function answer(pending: Promise<Record<string, unknown>>): Promise<CommandAnswer> {
  const response = await pending;
  if (response.result && typeof response.result === 'object') return { result: response.result as Record<string, unknown> };
  const error = response.error;
  if (error && typeof error === 'object') {
    const { code, message } = error as { code?: unknown; message?: unknown };
    return { error: { code: typeof code === 'string' ? code : 'controller_error', message: typeof message === 'string' ? message : 'The Controller refused the command.' } };
  }
  // A Controller that predates these commands answers with its own error text.
  return { error: { code: 'unsupported_configuration', message: typeof error === 'string' ? `${error} Update the Controller.` : 'The Controller returned an invalid answer.' } };
}

/** One JSON request per connection, as both Controller sockets take it. */
export function socketCall(socket: string, payload: Record<string, unknown>, connect: typeof createConnection = createConnection, timeoutMs = 120_000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const connection = connect(socket);
    let output = '';
    connection.setTimeout(timeoutMs, () => connection.destroy(new CliError('controller_unreachable', 'The Controller did not answer in time.')));
    // Windows named pipes do not support the half-close that ends a request on Unix sockets.
    connection.on('connect', () => {
      const message = JSON.stringify(payload);
      if (process.platform === 'win32') connection.write(`${message}\n`); else connection.end(message);
    });
    connection.setEncoding('utf8');
    connection.on('data', (chunk: string) => { output += chunk; });
    connection.on('error', (error: NodeJS.ErrnoException) => {
      if (error instanceof CliError) { reject(error); return; }
      const sandboxed = error.code === 'EPERM' || error.code === 'EACCES';
      reject(new CliError('controller_unreachable', sandboxed
        ? `The Controller socket is blocked (${error.code}); a sandbox may not allow it.`
        : `The Controller is not reachable (${error.code ?? 'unknown error'}); it may not be running.`));
    });
    connection.on('close', hadError => {
      if (hadError) return;
      try {
        const response: unknown = JSON.parse(output);
        if (response && typeof response === 'object' && !Array.isArray(response)) { resolve(response as Record<string, unknown>); return; }
      } catch { /* Reported below. */ }
      reject(new CliError('controller_unreachable', 'The Controller returned an invalid answer.'));
    });
  });
}
