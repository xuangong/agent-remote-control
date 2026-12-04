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
  expect(hostRequest(['incidents'])).toEqual({ command: 'incidents', action: 'list', allHosts: true });
  expect(hostRequest(['incidents', 'list', '--host', 'h'])).toEqual({ command: 'incidents', action: 'list', host: 'h' });
  expect(hostRequest(['incidents', 'stats'])).toEqual({ command: 'incidents', action: 'stats' });
  expect(hostRequest(['incidents', 'read', 'inc-m1abc2de-7f3a'])).toEqual({ command: 'incidents', action: 'read', incidentId: 'inc-m1abc2de-7f3a', allHosts: true });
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

const listed = (hosts: Array<Record<string, unknown>>) => ({ status: 200, data: { hosts } });
const known = [
  { id: 'host-1', name: 'Mac mini', online: true, incidents: true },
  { id: 'host-2', name: 'Office PC', online: true, incidents: true },
  { id: 'host-3', name: 'Laptop', online: false, incidents: true },
  { id: 'host-4', name: 'Broken', online: true, incidents: true },
  { id: 'host-5', name: 'Old Controller', online: true },
];
const row = (id: string, capturedAt: number) => ({ id, trigger: 'error', capturedAt, code: 'stalled', repeats: 1 });

it('parses host rename: a name, or --clear, for this Host or a named one', () => {
  expect(hostRequest(['rename', 'Main Mac'])).toEqual({ command: 'rename', name: 'Main Mac' });
  expect(hostRequest(['rename', 'Main Mac', '--host', 'h'])).toEqual({ command: 'rename', name: 'Main Mac', host: 'h' });
  expect(hostRequest(['rename', '--clear'])).toEqual({ command: 'rename', name: null });
  for (const args of [['rename'], ['rename', 'A', '--clear'], ['rename', 'A', 'B'], ['rename', 'x'.repeat(65)], ['rename', '  ']]) expect(() => hostRequest(args)).toThrow(CliError);
});

it('renames a Host through the Relay and prints its names', async () => {
  const { value, calls } = access({ 'relay PUT /v1/remote/hosts/host-1/name': body => ({ status: 200, data: { id: 'host-1', name: (body as { name: string }).name, machineName: 'Mac mini', nameSet: true } }) });
  expect(await runHostRequest({ command: 'rename', name: 'Main Mac' }, value)).toEqual({ result: { host: { id: 'host-1', name: 'Main Mac', machineName: 'Mac mini', nameSet: true } } });
  expect(calls).toEqual(['relay PUT /v1/remote/hosts/host-1/name {"name":"Main Mac"}']);
  const refused = access({ 'relay PUT /v1/remote/hosts/host-1/name': () => ({ status: 403, data: { code: 'owner_required', error: 'Only the owner.' } }) });
  expect(await runHostRequest({ command: 'rename', name: 'X' }, refused.value)).toEqual({ error: { code: 'owner_required', message: 'Only the owner.' } });
});

it('lists the incidents of every Host with its name, newest first, and names the Hosts it could not read', async () => {
  const { value } = access({
    'relay GET /v1/remote/hosts': () => listed(known),
    'host GET incidents': () => ({ status: 200, data: { incidents: [row('inc-aaaaaaaa-0001', 100)] } }),
    'relay GET /v1/remote/hosts/host-2/incidents': () => ({ status: 200, data: { incidents: [row('inc-bbbbbbbb-0002', 300)] } }),
    'relay GET /v1/remote/hosts/host-4/incidents': () => ({ status: 504, data: { code: 'host_timeout', error: 'The Host did not answer.' } }),
  });
  expect(await runHostRequest({ command: 'incidents', action: 'list', allHosts: true }, value)).toEqual({ result: {
    incidents: [{ ...row('inc-bbbbbbbb-0002', 300), host: { id: 'host-2', name: 'Office PC' } }, { ...row('inc-aaaaaaaa-0001', 100), host: { id: 'host-1', name: 'Mac mini' } }],
    unreachableHosts: [{ id: 'host-3', name: 'Laptop', reason: 'offline' }, { id: 'host-4', name: 'Broken', reason: 'host_timeout' }, { id: 'host-5', name: 'Old Controller', reason: 'unsupported' }],
  } });
});

it('reads one incident from whichever Host has it, trying its own Host first, and says which Hosts it tried when none has it', async () => {
  const record = { id: 'inc-m1abc2de-7f3a', code: 'stalled' };
  const missing = { status: 404, data: { code: 'incident_unknown', error: 'No such incident on this Host.' } };
  const { value, calls } = access({
    'relay GET /v1/remote/hosts': () => listed(known),
    'host GET incidents/inc-m1abc2de-7f3a': () => missing,
    'relay GET /v1/remote/hosts/host-2/incidents/inc-m1abc2de-7f3a': () => ({ status: 200, data: record }),
  });
  expect(await runHostRequest({ command: 'incidents', action: 'read', incidentId: 'inc-m1abc2de-7f3a', allHosts: true }, value))
    .toEqual({ result: { controller: record, relay: null, host: { id: 'host-2', name: 'Office PC' } } });
  expect(calls.slice(0, 3)).toEqual(['relay GET /v1/remote/hosts', 'host GET incidents/inc-m1abc2de-7f3a', 'relay GET /v1/remote/hosts/host-2/incidents/inc-m1abc2de-7f3a']);
  const none = access({ 'relay GET /v1/remote/hosts': () => listed(known), 'host GET incidents/inc-m1abc2de-7f3a': () => missing });
  expect(await runHostRequest({ command: 'incidents', action: 'read', incidentId: 'inc-m1abc2de-7f3a', allHosts: true }, none.value)).toEqual({ error: {
    code: 'incident_unknown', message: 'No Host has this incident. Tried: Mac mini (host-1), Office PC (host-2), Broken (host-4). Pass --host to ask one Host.' } });
});

it('reads only its own Host when the Relay cannot be asked', async () => {
  const { value } = access({ 'host GET incidents': () => ({ status: 200, data: { incidents: [] } }) });
  value.relay = async () => { throw new CliError('signed_out', 'Sign in.'); };
  expect(await runHostRequest({ command: 'incidents', action: 'list', allHosts: true }, value)).toEqual({ result: { incidents: [] } });
});
