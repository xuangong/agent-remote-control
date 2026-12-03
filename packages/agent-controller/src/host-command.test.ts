import { expect, it } from 'vitest';
import { hostRequest, relayHostAccess, runHostRequest, type HostAccess, type HostResponse } from './host-command.js';
import { CliError } from './command-output.js';

function access(routes: Record<string, (body?: unknown) => HostResponse>, registered: string | null = 'host-1') {
  const id = registered ?? undefined;
  const calls: string[] = [];
  const answer = (kind: string) => async (method: string, path: string, body?: unknown) => {
    calls.push(`${kind} ${method} ${path}${body === undefined ? '' : ` ${JSON.stringify(body)}`}`);
    const route = routes[`${kind} ${method} ${path}`];
    return route ? route(body) : { status: 404, data: { error: 'No such route.' } };
  };
  const value: HostAccess = { id: async () => id, host: answer('host'), relay: answer('relay'),
    describe: async () => ({ id, name: 'Mac', providers: [{ providerId: 'codex', displayName: 'Codex' }] }) };
  return { value, calls };
}

it('parses host commands, rejecting options that do not apply', () => {
  expect(hostRequest(['read', '--host', 'h'])).toEqual({ command: 'read', host: 'h' });
  expect(hostRequest(['providers', 'set', 'claude', '--enabled', 'false'])).toEqual({ command: 'providers', action: 'set', providerId: 'claude', enabled: false });
  expect(hostRequest(['providers', 'path', 'claude', 'C:\\Tools\\claude.exe'])).toEqual({ command: 'providers', action: 'path', providerId: 'claude', path: 'C:\\Tools\\claude.exe' });
  expect(hostRequest(['providers', 'path', 'claude', 'auto', '--host', 'h'])).toEqual({ command: 'providers', action: 'path', providerId: 'claude', path: null, host: 'h' });
  expect(hostRequest(['workspaces', 'create', '/work', 'new'])).toEqual({ command: 'workspaces', action: 'create', parentPath: '/work', name: 'new' });
  expect(hostRequest(['tunnel', 'start', '--accept-license'])).toEqual({ command: 'tunnel', action: 'start' });
  expect(hostRequest(['stop-sessions', '--operation-id', 'stop-1']).operationId).toMatch(/^[0-9a-f-]{36}$/);
  expect(hostRequest(['stop-sessions', '--operation-id', 'stop-1']).operationId).toBe(hostRequest(['stop-sessions', '--operation-id', 'stop-1']).operationId);
  for (const args of [['tunnel', 'start'], ['list', '--host', 'h'], ['read', '--enabled', 'true'], ['providers', 'set', 'x', '--enabled', 'yes'], ['providers', 'path', 'claude'], ['providers', 'path'], ['providers', 'path', 'claude', '/a', '/b'], ['providers', 'path', 'claude', '/a', '--enabled', 'true'], ['unknown']]) {
    expect(() => hostRequest(args)).toThrow(CliError);
  }
});

it('changes provider settings at the revision it read, and lists folders beside workspaces', async () => {
  const { value, calls } = access({
    'host GET provider-settings': () => ({ status: 200, data: { revision: 'r1', providers: [] } }),
    'host POST provider-settings': body => ({ status: 200, data: { revision: 'r2', changed: body } }),
    'host GET workspaces?providerId=codex': () => ({ status: 200, data: { workspaces: [{ id: 'w', name: 'w', path: '/work' }] } }),
    'host GET workspace-folders?providerId=codex&path=%2Fwork': () => ({ status: 200, data: { path: '/work', folders: [] } }),
  });
  expect(await runHostRequest({ command: 'providers', action: 'set', providerId: 'claude', enabled: false }, value))
    .toEqual({ result: { revision: 'r2', changed: { providerId: 'claude', enabled: false, revision: 'r1' } } });
  expect(await runHostRequest({ command: 'workspaces', path: '/work' }, value)).toEqual({ result: { workspaces: [{ id: 'w', name: 'w', path: '/work' }], folders: { path: '/work', folders: [] } } });
  expect(calls).toContain('host GET workspace-folders?providerId=codex&path=%2Fwork');
});

it('chooses an executable at the revision it read, and says why the Host refused one', async () => {
  const { value, calls } = access({
    'host GET provider-settings': () => ({ status: 200, data: { revision: 'r1', providers: [] } }),
    'host POST provider-executable': body => (body as { path: string | null }).path === '/missing'
      ? { status: 422, data: { error: '/missing is not a file.', code: 'not_a_file' } } : { status: 200, data: { revision: 'r2', chosen: body } },
  });
  expect(await runHostRequest({ command: 'providers', action: 'path', providerId: 'claude', path: '/usr/bin/claude' }, value))
    .toEqual({ result: { revision: 'r2', chosen: { providerId: 'claude', path: '/usr/bin/claude', revision: 'r1' } } });
  expect(await runHostRequest({ command: 'providers', action: 'path', providerId: 'claude', path: null }, value)).toMatchObject({ result: { chosen: { path: null } } });
  expect(await runHostRequest({ command: 'providers', action: 'path', providerId: 'claude', path: '/missing' }, value)).toEqual({ error: { code: 'not_a_file', message: '/missing is not a file.' } });
  expect(calls.filter(call => call.startsWith('host POST provider-executable'))).toHaveLength(3);
});

it('asks the Relay for what only it keeps, and names the Host there', async () => {
  const { value, calls } = access({
    'relay GET /v1/remote/hosts/host-1/controller-update': () => ({ status: 200, data: { state: 'idle' } }),
    'relay GET /v1/remote/controller-release': () => ({ status: 200, data: { release: { version: '0.2.76' } } }),
    'relay POST /v1/remote/hosts/host-1/previews/p1/unregister': () => ({ status: 200, data: { registration: { id: 'p1' } } }),
    'host POST stop': () => ({ status: 409, data: { code: 'operation_conflict', error: 'Used for another change.' } }),
  });
  expect(await runHostRequest({ command: 'update' }, value)).toEqual({ result: { status: { state: 'idle' }, release: { version: '0.2.76' } } });
  expect(await runHostRequest({ command: 'previews', action: 'remove', previewId: 'p1' }, value)).toEqual({ result: { registration: { id: 'p1' } } });
  expect(await runHostRequest({ command: 'stop-sessions', operationId: 'op' }, value)).toEqual({ error: { code: 'operation_conflict', message: 'Used for another change.' } });
  expect(await runHostRequest({ command: 'previews', action: 'renew', previewId: '../x' }, value)).toMatchObject({ error: { code: 'invalid_request' } });
  expect(await runHostRequest({ command: 'previews' }, access({}, null).value)).toMatchObject({ error: { code: 'host_unregistered' } });
  expect(calls).toContain('relay POST /v1/remote/hosts/host-1/previews/p1/unregister {}');
});

it('reaches another Host through the Relay with the signed-in owner', async () => {
  const requests: Array<{ url: string; method: string }> = [];
  const fetcher = (async (url: string | URL, init?: RequestInit) => {
    requests.push({ url: String(url), method: init?.method ?? 'GET' });
    return Response.json(String(url).endsWith('/v1/remote/hosts') ? { hosts: [{ id: 'other', name: 'Linux', providers: [] }] } : { state: 'running' });
  }) as typeof fetch;
  const remote = relayHostAccess({ serverUrl: 'https://relay.example', basePath: '/u/alice/', cookieName: 'arc_session', token: 't'.repeat(43), expiresAt: 0 }, 'other', fetcher);
  expect(await runHostRequest({ command: 'read', host: 'other' }, remote)).toEqual({ result: { host: { id: 'other', name: 'Linux', providers: [] } } });
  expect(await runHostRequest({ command: 'tunnel', action: 'status' }, remote)).toEqual({ result: { state: 'running' } });
  expect(requests.map(request => request.url)).toEqual(['https://relay.example/u/alice/v1/remote/hosts', 'https://relay.example/u/alice/v1/remote/hosts/other/vscode-tunnel']);
  expect(await runHostRequest({ command: 'read' }, relayHostAccess({ serverUrl: 'https://relay.example', basePath: '/u/alice/', cookieName: 'arc_session', token: 't'.repeat(43), expiresAt: 0 }, 'gone', fetcher)))
    .toMatchObject({ error: { code: 'host_not_found' } });
});

const incidentRecord = { version: 1, id: 'inc-m1abc2de-7f3a', requestId: 'req-1', code: 'native_unresponsive', trigger: 'hang' };

it('parses the incident commands: list by default, read with an incident id, stats, and nothing else', () => {
  expect(hostRequest(['incidents'])).toEqual({ command: 'incidents', action: 'list' });
  expect(hostRequest(['incidents', 'list', '--host', 'h'])).toEqual({ command: 'incidents', action: 'list', host: 'h' });
  expect(hostRequest(['incidents', 'stats'])).toEqual({ command: 'incidents', action: 'stats' });
  expect(hostRequest(['incidents', 'read', 'inc-m1abc2de-7f3a'])).toEqual({ command: 'incidents', action: 'read', incidentId: 'inc-m1abc2de-7f3a' });
  for (const bad of [['incidents', 'read'], ['incidents', 'read', '../x'], ['incidents', 'delete'], ['incidents', 'stats', 'x'], ['incidents', '--enabled', 'true']]) {
    expect(() => hostRequest(bad)).toThrow();
  }
});

it('lists incidents and reads the numbers from the Host, read-only', async () => {
  const { value, calls } = access({
    'host GET incidents': () => ({ status: 200, data: { incidents: [] } }),
    'host GET incidents/stats': () => ({ status: 200, data: { opens: 0, succeeded: 0, hangs: 0, topCodes: [], windowMs: 1 } }),
  });
  expect(await runHostRequest({ command: 'incidents', action: 'list' }, value)).toEqual({ result: { incidents: [] } });
  expect(await runHostRequest({ command: 'incidents', action: 'stats' }, value)).toMatchObject({ result: { opens: 0 } });
  expect(calls.every(call => call.startsWith('host GET'))).toBe(true);
});

it('reads an incident and merges the Relay leg of its request', async () => {
  const leg = { requestId: 'req-1', hostId: 'host-1', kind: 'attach', outcome: 'timeout', events: [] };
  const { value, calls } = access({
    'host GET incidents/inc-m1abc2de-7f3a': () => ({ status: 200, data: incidentRecord }),
    'relay GET /v1/remote/hosts/host-1/request-legs/req-1': () => ({ status: 200, data: leg }),
  });
  expect(await runHostRequest({ command: 'incidents', action: 'read', incidentId: 'inc-m1abc2de-7f3a' }, value)).toEqual({ result: { controller: incidentRecord, relay: leg } });
  expect(calls).toEqual(['host GET incidents/inc-m1abc2de-7f3a', 'relay GET /v1/remote/hosts/host-1/request-legs/req-1']);
});

it('still reads an incident when the Relay cannot be asked or has no leg, and says so', async () => {
  const { value } = access({ 'host GET incidents/inc-m1abc2de-7f3a': () => ({ status: 200, data: incidentRecord }) });
  const answer = await runHostRequest({ command: 'incidents', action: 'read', incidentId: 'inc-m1abc2de-7f3a' }, value);
  expect(answer).toMatchObject({ result: { controller: incidentRecord, relay: null, relayNote: expect.stringContaining('no leg') } });
  const missing = access({ 'host GET incidents/inc-m1abc2de-7f3a': () => ({ status: 404, data: { code: 'incident_unknown', error: 'No such incident on this Host.' } }) });
  expect(await runHostRequest({ command: 'incidents', action: 'read', incidentId: 'inc-m1abc2de-7f3a' }, missing.value)).toEqual({ error: { code: 'incident_unknown', message: 'No such incident on this Host.' } });
});

it('reaches the incidents of another Host through the Relay routes', async () => {
  const seen: string[] = [];
  const fetcher = (async (url: string) => { seen.push(String(url)); return new Response(JSON.stringify({ incidents: [] }), { status: 200, headers: { 'content-type': 'application/json' } }); }) as unknown as typeof fetch;
  const remote = relayHostAccess({ serverUrl: 'https://relay.example', basePath: '/u/alice/', cookieName: 'arc_session', token: 't'.repeat(43), expiresAt: 0 }, 'host-9', fetcher);
  await runHostRequest({ command: 'incidents', action: 'list' }, remote);
  expect(seen[0]).toContain('/v1/remote/hosts/host-9/incidents');
});
