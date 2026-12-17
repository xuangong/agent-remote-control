import { describe, expect, it } from 'vitest';
import { hostRequest, noteFromFile, relayHostAccess, runHostRequest, saveBundle, waitForRestart, type HostAccess, type HostResponse } from './host-command.js';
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
  expect(hostRequest(['team-status'])).toEqual({ command: 'team-status' });
  expect(() => hostRequest(['team-status', '--host', 'h'])).toThrow();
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

it('parses host note: read, or set from text or from a file, for this Host or a named one', () => {
  expect(hostRequest(['note'])).toEqual({ command: 'note' });
  expect(hostRequest(['note', '--host', 'h'])).toEqual({ command: 'note', host: 'h' });
  expect(hostRequest(['note', 'set', 'Front-end repos under ~/work, use Claude.', '--host', 'h'])).toEqual({ command: 'note', action: 'set', text: 'Front-end repos under ~/work, use Claude.', host: 'h' });
  expect(hostRequest(['note', 'set', 'Small memory.', '--why', 'it ran out'])).toEqual({ command: 'note', action: 'set', text: 'Small memory.', why: 'it ran out' });
  expect(hostRequest(['note', 'set', '--file', 'note.txt'])).toEqual({ command: 'note', action: 'set', file: 'note.txt' });
  expect(hostRequest(['note', 'set', ''])).toEqual({ command: 'note', action: 'set', text: '' });
  for (const args of [['note', 'set'], ['note', 'set', 'a', '--file', 'f'], ['note', 'set', 'a', 'b'], ['note', 'edit'], ['note', '--file', 'f'], ['note', '--why', 'x'], ['note', 'set', 'x'.repeat(2001)]]) expect(() => hostRequest(args)).toThrow(CliError);
});

it('reads a note file, and refuses one that is missing or over the limit before sending anything', async () => {
  await expect(noteFromFile('n.txt', async () => 'Use Claude.\n')).resolves.toBe('Use Claude.\n');
  await expect(noteFromFile('missing.txt', async () => { throw new Error('ENOENT'); })).rejects.toMatchObject({ message: 'Cannot read missing.txt.' });
  await expect(noteFromFile('big.txt', async () => 'x'.repeat(2001))).rejects.toThrow('2000');
});

it('reads a Host note with its history, and says when there is none', async () => {
  const edit = { version: 1, at: 1000, by: { kind: 'person' }, text: 'Use Claude.' };
  const { value, calls } = access({ 'relay GET /v1/remote/hosts/host-1/note': () => ({ status: 200, data: { id: 'host-1', note: { ...edit }, canEdit: true, limit: 2000, history: [edit] } }) });
  expect(await runHostRequest({ command: 'note' }, value)).toEqual({ result: { host: { id: 'host-1' }, note: edit, canEdit: true, limit: 2000, history: [edit] } });
  expect(calls).toEqual(['relay GET /v1/remote/hosts/host-1/note']);
  const none = access({ 'relay GET /v1/remote/hosts/host-1/note': () => ({ status: 200, data: { id: 'host-1', note: null, canEdit: false, limit: 2000 } }) });
  expect(await runHostRequest({ command: 'note' }, none.value)).toEqual({ result: { host: { id: 'host-1' }, note: null, canEdit: false, limit: 2000 } });
});

it('sets a Host note as the person and prints the saved note; the Relay\'s refusals come back with their reason', async () => {
  const { value, calls } = access({ 'relay PUT /v1/remote/hosts/host-1/note': body => ({ status: 200, data: { id: 'host-1', note: { version: 2, text: (body as { text: string }).text }, canEdit: true, limit: 2000, history: [] } }) });
  expect(await runHostRequest({ command: 'note', action: 'set', text: 'Small memory.', why: 'ran out' }, value)).toMatchObject({ result: { host: { id: 'host-1' }, note: { version: 2, text: 'Small memory.' } } });
  expect(calls).toEqual(['relay PUT /v1/remote/hosts/host-1/note {"text":"Small memory.","why":"ran out"}']);
  const refused = access({ 'relay PUT /v1/remote/hosts/host-1/note': () => ({ status: 403, data: { code: 'owner_required', error: 'Only the owner.' } }) });
  expect(await runHostRequest({ command: 'note', action: 'set', text: 'X' }, refused.value)).toEqual({ error: { code: 'owner_required', message: 'Only the owner.' } });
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

describe('the maintenance commands', () => {
  const status = { controller: { startedAt: 100 } };
  it('parses the four named actions and nothing that takes a command', () => {
    expect(hostRequest(['status'])).toEqual({ command: 'status' });
    expect(hostRequest(['status', '--host', 'h'])).toEqual({ command: 'status', host: 'h' });
    expect(hostRequest(['restart', '--host', 'h'])).toMatchObject({ command: 'restart', host: 'h', operationId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(hostRequest(['restart', '--operation-id', 'op-1']).operationId).toBe(hostRequest(['restart', '--operation-id', 'op-1']).operationId);
    expect(hostRequest(['restart', '--wait'])).toMatchObject({ command: 'restart', wait: true });
    expect(hostRequest(['end-process', '5151'])).toEqual({ command: 'end-process', pid: 5151 });
    expect(hostRequest(['end-process', 'local/claude/abc', '--host', 'h'])).toEqual({ command: 'end-process', address: 'local/claude/abc', host: 'h' });
    expect(hostRequest(['end-program', 'a3f9c2d10'])).toEqual({ command: 'end-program', group: 'a3f9c2d10' });
    expect(hostRequest(['end-program', 'a3f9c2d10', '--host', 'h'])).toEqual({ command: 'end-program', group: 'a3f9c2d10', host: 'h' });
    expect(hostRequest(['diagnostics'])).toEqual({ command: 'diagnostics' });
    expect(hostRequest(['diagnostics', '--out', 'bundle.zip'])).toEqual({ command: 'diagnostics', out: 'bundle.zip' });
    for (const args of [['status', 'x'], ['restart', '--out', 'x'], ['end-process'], ['end-process', '1', '2'], ['end-process', '0'], ['end-process', 'rm -rf /'], ['end-process', '5151', '--signal', 'KILL'], ['end-program'], ['end-program', 'Google Chrome'], ['end-program', '4242'], ['end-program', 'a3f9c2d10', 'a3f9c2d11'], ['end-program', 'a3f9c2d10', '--signal', 'KILL'], ['diagnostics', '--path', '/etc'], ['diagnostics', 'x']]) {
      expect(() => hostRequest(args)).toThrow(CliError);
    }
  });
  it('asks the Host for each action by its fixed route', async () => {
    const t = access({
      'host GET maintenance/status?record=1': () => ({ status: 200, data: status }),
      'host POST maintenance/restart': body => ({ status: 202, data: { ...(body as object), supervisor: 'launchd', startedAt: 100 } }),
      'host POST maintenance/end-process': body => ({ status: 200, data: { ...(body as object), outcome: 'killed', released: true } }),
      'host POST maintenance/end-program': () => ({ status: 200, data: { name: 'Google Chrome', processes: 2, stopped: 2, forced: 0, gone: 0, refused: 0, survived: 0 } }),
      'host POST maintenance/diagnostics': () => ({ status: 200, data: { filename: 'b.zip', bytes: 3, zipBase64: 'AAEC', shortened: [] } }),
    });
    expect(await runHostRequest({ command: 'status' }, t.value)).toEqual({ result: status });
    expect(await runHostRequest({ command: 'restart', operationId: 'restart-op-0001' }, t.value)).toMatchObject({ result: { operationId: 'restart-op-0001', supervisor: 'launchd' } });
    expect(await runHostRequest({ command: 'end-process', pid: 5151 }, t.value)).toMatchObject({ result: { pid: 5151, released: true } });
    expect(await runHostRequest({ command: 'end-process', address: 'local/claude/abc' }, t.value)).toMatchObject({ result: { address: 'local/claude/abc' } });
    expect(await runHostRequest({ command: 'end-program', group: 'a3f9c2d10' }, t.value)).toMatchObject({ result: { name: 'Google Chrome' } });
    expect(t.calls.filter(call => call.includes('end-program'))).toEqual(['host POST maintenance/end-program {"group":"a3f9c2d10"}']);
    expect(await runHostRequest({ command: 'diagnostics', out: '/etc/passwd' }, t.value)).toMatchObject({ result: { filename: 'b.zip' } });
    expect(t.calls).toContain('host POST maintenance/diagnostics {}');
    expect(t.calls.filter(call => call.includes('end-process'))).toEqual(['host POST maintenance/end-process {"pid":5151}', 'host POST maintenance/end-process {"address":"local/claude/abc"}']);
  });
  it('says why a Host refused, in the Host\'s words', async () => {
    const t = access({ 'host POST maintenance/restart': () => ({ status: 409, data: { code: 'unsupervised', error: 'This Controller runs in the foreground.' } }),
      'host POST maintenance/end-process': () => ({ status: 409, data: { code: 'process_not_owned', error: 'Process 1 is not one this Controller started.' } }),
      'host POST maintenance/end-program': () => ({ status: 409, data: { code: 'program_protected', error: 'This program is part of the system and cannot be ended from here.' } }) });
    expect(await runHostRequest({ command: 'restart', operationId: 'restart-op-0001' }, t.value)).toEqual({ error: { code: 'unsupervised', message: 'This Controller runs in the foreground.' } });
    expect(await runHostRequest({ command: 'end-process', pid: 1 }, t.value)).toEqual({ error: { code: 'process_not_owned', message: 'Process 1 is not one this Controller started.' } });
    expect(await runHostRequest({ command: 'end-program', group: 'a3f9c2d10' }, t.value)).toEqual({ error: { code: 'program_protected', message: 'This program is part of the system and cannot be ended from here.' } });
  });
  it('waits for a restart until the Controller reports a later start, and gives up at the deadline', async () => {
    let now = 0; const reads: number[] = [];
    const sleep = async (ms: number) => { now += ms; };
    const ok = await waitForRestart(async () => { reads.push(now); return now < 9_000 ? undefined : { controller: { startedAt: 500 } }; }, 100, { now: () => now, sleep, timeoutMs: 60_000, pollMs: 3_000 });
    expect(ok).toEqual({ back: true, startedAt: 500 });
    expect(reads).toEqual([0, 3_000, 6_000, 9_000]);
    const same = await waitForRestart(async () => ({ controller: { startedAt: 100 } }), 100, { now: () => now, sleep, timeoutMs: 10_000, pollMs: 3_000 });
    expect(same).toEqual({ back: false });
  });
  it('writes a bundle only where it was told, from the Host\'s answer, and never prints the zip', async () => {
    const written: Array<[string, Buffer]> = [];
    const result = await saveBundle({ filename: 'host-diagnostics-1.zip', bytes: 3, zipBase64: 'AAEC', shortened: ['controller.log'] }, undefined, async (file, data) => { written.push([file, data]); }, '/work');
    expect(written).toEqual([['/work/host-diagnostics-1.zip', Buffer.from([0, 1, 2])]]);
    expect(result).toEqual({ file: '/work/host-diagnostics-1.zip', bytes: 3, shortened: ['controller.log'] });
    const out = await saveBundle({ filename: 'x.zip', bytes: 3, zipBase64: 'AAEC', shortened: [] }, 'mine.zip', async (file, data) => { written.push([file, data]); }, '/work');
    expect(out.file).toBe('/work/mine.zip');
  });
});
