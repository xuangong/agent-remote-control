// @vitest-environment node
import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { SESSION_REQUEST_ID_HEADER, isSessionRequestId } from '@orchardworks/agent-remote-protocol';
import { errorWords, translator } from '@orchardworks/agent-client';
import { RemoteHostClient, SessionDirectoryClient, sessionHistoryUnavailable } from './directory-client.js';
import { stubMemoryFetch } from '../test/memory-fetch.js';

afterEach(() => vi.unstubAllGlobals());

it('forwards captured snapshot provenance through hosted and legacy local create requests', async () => {
  const bodies: unknown[] = [];
  stubMemoryFetch(({ body }) => { bodies.push(JSON.parse(body)); return { json: { agentId: 'new', nativeSessionId: 'created' } }; });
  const origin = 'https://relay.example';
  const creationSource = { providerId: 'codex', nativeSessionId: 'captured-source' };
  for (const hostId of ['paired-host', 'local']) {
    await new SessionDirectoryClient(origin, fetch, hostId).create('copilot', 'snapshot', { creationSource, cwd: '/workspace' });
  }
  expect(bodies).toEqual(Array(2).fill({ providerId: 'copilot', operationId: 'snapshot', creationSource, cwd: '/workspace' }));
});

it('requests fresh Controller discovery only for a manual refresh', async () => {
  const paths: string[] = [];
  stubMemoryFetch(({ path }) => { paths.push(path); return { json: { release: null } }; });
  const client = new RemoteHostClient('https://relay.example/u/tenant/');
  await client.controllerRelease();
  await client.controllerRelease({ refresh: true });
  expect(paths).toEqual(['/u/tenant/v1/remote/controller-release', '/u/tenant/v1/remote/controller-release?refresh=1']);
});

it('revokes the selected Host over the user-scoped HTTP endpoint', async () => {
  const requests: Array<{ method?: string; path?: string; body: string; contentType?: string | null }> = [];
  stubMemoryFetch(({ method, path, body, headers }) => { requests.push({ method, path, body, contentType: headers.get('content-type') }); return { json: {} }; });
  const client = new RemoteHostClient('https://relay.example/u/tenant/');
  await client.revoke('host/one');
  expect(requests).toEqual([{ method: 'POST', path: '/u/tenant/v1/remote/hosts/host%2Fone/revoke', body: '{}', contentType: 'application/json' }]);
});

it('sends owner stop and rotation requests without credentials and retains fresh-auth error codes', async () => {
  const paths: string[] = [];
  stubMemoryFetch(({ method, path, body, headers }) => {
    paths.push(path);
    expect(method).toBe('POST');
    if (path.endsWith('/rotate')) expect(body).toBe('{}');
    else expect(JSON.parse(body)).toEqual({ operationId: expect.any(String) });
    expect(headers.get('authorization')).toBeNull();
    if (path.endsWith('/rotate')) return { status: 403, json: { code: 'reauthentication_required', loginUrl: 'https://untrusted.example' } };
    return { json: { results: [{ agentId: 'one', status: 'unsupported' }] } };
  });
  const client = new RemoteHostClient('https://relay.example/u/tenant/');
  await expect(client.rotate('host/one')).rejects.toMatchObject({ code: 'reauthentication_required', status: 403, message: 'A recent sign-in is required.' });
  expect(await client.stop('host/one')).toEqual({ results: [{ agentId: 'one', status: 'unsupported' }] });
  expect(paths).toEqual(['/u/tenant/v1/remote/hosts/host%2Fone/rotate', '/u/tenant/v1/remote/hosts/host%2Fone/stop']);
});


it('lists the executables of a coding agent and chooses one, and keeps the Host\'s refusal as a reason the page can translate', async () => {
  const requests: Array<{ method?: string; path?: string; body: string }> = [];
  const settings = { revision: 'two', providers: [{ providerId: 'claude', displayName: 'Claude Code', state: 'enabled' }] };
  stubMemoryFetch(({ method, path, body }) => {
    requests.push({ method, path, body });
    if (method === 'GET') return { json: { providerId: 'claude', candidates: [{ path: 'C:\\Tools\\claude.exe', source: 'path', version: '2.1.250', current: true }] } };
    if (JSON.parse(body).path === 'C:\\Old\\claude.exe') return { status: 422, json: { error: 'too old', code: 'version_too_old', data: { found: '2.1.1', minimum: '2.1.247' } } };
    return { json: settings };
  });
  const client = new RemoteHostClient('https://relay.example/u/tenant/');
  expect(await client.providerCandidates('host/one', 'claude')).toEqual({ providerId: 'claude', candidates: [{ path: 'C:\\Tools\\claude.exe', source: 'path', version: '2.1.250', current: true }] });
  expect(await client.providerExecutable('host/one', { providerId: 'claude', path: null, revision: 'one' })).toEqual(settings);
  const refused = await client.providerExecutable('host/one', { providerId: 'claude', path: 'C:\\Old\\claude.exe', revision: 'one' }).catch(error => error);
  expect(refused).toMatchObject({ code: 'version_too_old', status: 422, messageKey: 'hosts.providers.reason.versionTooOld', messageParams: { found: '2.1.1', minimum: '2.1.247' } });
  expect(requests.map(request => [request.method, request.path])).toEqual([
    ['GET', '/u/tenant/v1/remote/hosts/host%2Fone/provider-executable?providerId=claude'],
    ['POST', '/u/tenant/v1/remote/hosts/host%2Fone/provider-executable'],
    ['POST', '/u/tenant/v1/remote/hosts/host%2Fone/provider-executable'],
  ]);
});

it('retains the server request ID, status and error code when opening a session', async () => {
  const client = new SessionDirectoryClient('http://localhost/', async () => Response.json({
    code: 'native_history_timeout', error: 'History deadline', requestId: 'request-123',
  }, { status: 503 }));
  await expect(client.attach('codex', 'native')).rejects.toMatchObject({
    code: 'native_history_timeout', status: 503, requestId: 'request-123', message: 'History deadline',
  });
});

it('manages pairing invitations using scoped URLs and explicit purposes', async () => {
  const requests: Array<{ method?: string; path?: string; body: string }> = [];
  stubMemoryFetch(({ method, path, body }) => {
    requests.push({ method, path, body });
    return { json: method === 'GET' ? { pairings: [], availablePurposes: ['host-only', 'gateway-setup'] } : { ok: true } };
  });
  const client = new RemoteHostClient('https://relay.example/u/tenant/');
  expect(await client.pairings()).toEqual({ pairings: [], availablePurposes: ['host-only', 'gateway-setup'] });
  await client.pair();
  await client.pair('gateway-setup');
  await client.revokePairing('invite/one');
  await client.deletePairing('invite/one');
  expect(requests).toEqual([
    { method: 'GET', path: '/u/tenant/v1/remote/pairings', body: '' },
    { method: 'POST', path: '/u/tenant/v1/remote/pairings', body: '{"purpose":"host-only"}' },
    { method: 'POST', path: '/u/tenant/v1/remote/pairings', body: '{"purpose":"gateway-setup"}' },
    { method: 'POST', path: '/u/tenant/v1/remote/pairings/invite%2Fone/revoke', body: '{}' },
    { method: 'DELETE', path: '/u/tenant/v1/remote/pairings/invite%2Fone', body: '' },
  ]);
});

it('queries daemon outcomes and posts one explicit intent with no automatic replay', async () => {
  const requests: Array<{ method?: string; path?: string; body: string }> = [];
  const revision = '00000000-0000-4000-8000-000000000001';
  const operationId = '00000000-0000-4000-8000-000000000002';
  let invalid = false;
  stubMemoryFetch(({ method, path, body }) => {
    requests.push({ method, path, body });
    return { json: invalid ? { phase: 'ready' } : { revision, phase: 'idle', updatedAt: 0 } };
  });
  const client = new RemoteHostClient('https://relay.example/u/tenant/');
  expect((await client.codexDaemon('host/one')).phase).toBe('idle');
  invalid = true;
  await expect(client.codexDaemon('host/one', { operationId, revision })).rejects.toThrow(/could not be verified/);
  expect(requests).toEqual([
    { method: 'GET', path: '/u/tenant/v1/remote/hosts/host%2Fone/codex-daemon', body: '' },
    { method: 'POST', path: '/u/tenant/v1/remote/hosts/host%2Fone/codex-daemon', body: JSON.stringify({ operationId, revision }) },
  ]);
});

it('reads a Host status and refuses one it cannot verify', async () => {
  const requests: string[] = [];
  let body: unknown = { sampledAt: 1, sessions: { running: 1, waiting: 0, idle: 0, failed: 0 }, cpu: { cores: 4, usage: 0.5 } };
  stubMemoryFetch(({ path }) => { requests.push(path); return { json: body }; });
  const client = new RemoteHostClient('https://relay.example/u/tenant/');
  expect((await client.hostStatus('host/one')).cpu).toEqual({ cores: 4, usage: 0.5 });
  body = { sampledAt: 1, sessions: { running: -1, waiting: 0, idle: 0, failed: 0 } };
  await expect(client.hostStatus('host/one')).rejects.toThrow(/could not be verified/);
  expect(requests).toEqual(['/u/tenant/v1/remote/hosts/host%2Fone/status', '/u/tenant/v1/remote/hosts/host%2Fone/status']);
});

it('keeps Handoff description and all action requests scoped to one Host and operation', async () => {
  const requests: Array<{ path: string; body: unknown }> = [];
  stubMemoryFetch(({ path, body }) => {
    requests.push({ path, body: JSON.parse(body) });
    const source = { controllerId: 'controller', providerId: 'opencode', nativeSessionId: 'A' };
    const role = { id: 'role', revision: 8, origin: source, current: source, workspace: { controllerId: 'controller', canonicalCwd: '/workspace' } };
    return { json: path.endsWith('/describe') ? { role, targets: [{ providerId: 'opencode', displayName: 'OpenCode' }], eligibility: { status: 'ready' } }
      : { role, record: { operationId: 'same-op', roleId: 'role', expectedRevision: 8, from: source, targetProviderId: 'opencode', phase: 'ready', startedAt: 'now', updatedAt: 'now' } } };
  });
  const client = new SessionDirectoryClient('https://relay.example/u/owner/', fetch, 'my-host');
  await client.describeSuccession('opencode', 'A');
  await client.prepareSuccession({ operationId: 'same-op', providerId: 'opencode', nativeSessionId: 'A', expectedRevision: 8, targetProviderId: 'opencode' });
  for (const action of ['commit', 'status', 'reconcile', 'cancel'] as const) await client.successionAction(action, 'same-op');
  expect(requests.map(item => item.path)).toEqual(['describe', 'prepare', 'commit', 'status', 'reconcile', 'cancel'].map(action => `/u/owner/v1/remote/hosts/my-host/succession/${action}`));
  expect(requests[0]!.body).toEqual({ providerId: 'opencode', nativeSessionId: 'A' });
  expect(requests.slice(2).map(item => item.body)).toEqual(Array(4).fill({ operationId: 'same-op' }));
  const original = { operationId: 'same-op', providerId: 'opencode', nativeSessionId: 'A', expectedRevision: 8, targetProviderId: 'opencode' };
  await client.successionAction('cancel', original.operationId, { original });
  expect(requests.at(-1)).toEqual({ path: '/u/owner/v1/remote/hosts/my-host/succession/cancel', body: original });
  await expect(client.successionAction('cancel', 'replacement-op', { original })).rejects.toThrow('original Handoff identity');
  await expect(client.successionAction('commit', original.operationId, { original })).rejects.toThrow('original Handoff identity');
  expect(requests).toHaveLength(7);
});

it('exposes only the Relay origin as the install target for a tenant-scoped client', () => {
  expect(new RemoteHostClient('https://private.example:8443/u/tenant/').serverUrl).toBe('https://private.example:8443');
});

it('reads and writes how many sessions a Host keeps ready, sending the limit of a PUT', async () => {
  const requests: Array<{ method?: string; path?: string; body: string }> = [];
  stubMemoryFetch(({ method, path, body }) => { requests.push({ method, path, body }); return { json: method === 'PUT' ? { limit: 3 } : { limit: 8, default: 8, max: 64 } }; });
  const client = new RemoteHostClient('https://relay.example/u/tenant/');
  expect(await client.warmLimit('host/one')).toEqual({ limit: 8, default: 8, max: 64 });
  expect(await client.setWarmLimit('host/one', 3)).toEqual({ limit: 3 });
  expect(requests).toEqual([
    { method: 'GET', path: '/u/tenant/v1/remote/hosts/host%2Fone/warm', body: '' },
    { method: 'PUT', path: '/u/tenant/v1/remote/hosts/host%2Fone/warm', body: JSON.stringify({ limit: 3 }) },
  ]);
});

it('reads and writes the smart reading choice of a Host, sending the body of a PUT', async () => {
  const requests: Array<{ method?: string; path?: string; body: string }> = [];
  stubMemoryFetch(({ method, path, body }) => { requests.push({ method, path, body }); return { json: { providers: method === 'PUT' ? ['codex'] : [] } }; });
  const client = new RemoteHostClient('https://relay.example/u/tenant/');
  expect(await client.smartReading('host/one')).toEqual({ providers: [] });
  expect(await client.setSmartReading('host/one', 'codex', true)).toEqual({ providers: ['codex'] });
  expect(requests).toEqual([
    { method: 'GET', path: '/u/tenant/v1/remote/hosts/host%2Fone/smart-reading', body: '' },
    { method: 'PUT', path: '/u/tenant/v1/remote/hosts/host%2Fone/smart-reading', body: '{"providerId":"codex","enabled":true}' }]);
});

it('sets a Host name with a PUT, clears it with null, and refuses an answer that names no name', async () => {
  const requests: Array<{ method?: string; path?: string; body: string }> = [];
  stubMemoryFetch(({ method, path, body }) => { requests.push({ method, path, body }); return { json: JSON.parse(body).name === null ? { id: 'h', name: 'homelab', nameSet: false } : { id: 'h', name: 'Main Mac', machineName: 'homelab', nameSet: true } }; });
  const client = new RemoteHostClient('https://relay.example/u/tenant/');
  expect(await client.setHostName('host/one', 'Main Mac')).toEqual({ name: 'Main Mac', machineName: 'homelab', nameSet: true });
  expect(await client.setHostName('host/one', null)).toEqual({ name: 'homelab', nameSet: false });
  expect(requests).toEqual([
    { method: 'PUT', path: '/u/tenant/v1/remote/hosts/host%2Fone/name', body: '{"name":"Main Mac"}' },
    { method: 'PUT', path: '/u/tenant/v1/remote/hosts/host%2Fone/name', body: '{"name":null}' }]);
  stubMemoryFetch(() => ({ json: {} }));
  await expect(new RemoteHostClient('https://relay.example/').setHostName('h', 'x')).rejects.toBeInstanceOf(Error);
});

it('reads, saves and restores a Host note over the Relay\'s note routes', async () => {
  const edit = { version: 2, at: 1000, by: { kind: 'bot', id: 'b_1', name: 'Chief' }, why: 'lesson', text: 'Node is v18.' };
  const detail = { id: 'h', note: edit, canEdit: true, limit: 2000, history: [edit] };
  const requests: Array<{ method?: string; path?: string; body: string }> = [];
  stubMemoryFetch(({ method, path, body }) => { requests.push({ method, path, body }); return { json: detail }; });
  const client = new RemoteHostClient('https://relay.example/u/tenant/');
  expect(await client.hostNote('host/one')).toEqual({ note: edit, canEdit: true, limit: 2000, history: [edit] });
  await client.setHostNote('host/one', 'Node is v18.', 'lesson');
  await client.restoreHostNote('host/one', 1);
  expect(requests).toEqual([
    { method: 'GET', path: '/u/tenant/v1/remote/hosts/host%2Fone/note', body: '' },
    { method: 'PUT', path: '/u/tenant/v1/remote/hosts/host%2Fone/note', body: '{"text":"Node is v18.","why":"lesson"}' },
    { method: 'POST', path: '/u/tenant/v1/remote/hosts/host%2Fone/note/restore', body: '{"version":1}' }]);
  stubMemoryFetch(() => ({ json: { id: 'h', note: 'not a note' } }));
  await expect(new RemoteHostClient('https://relay.example/').hostNote('h')).rejects.toBeInstanceOf(Error);
  stubMemoryFetch(() => ({ json: { id: 'h', note: null, canEdit: false, limit: 2000 } }));
  expect(await new RemoteHostClient('https://relay.example/').hostNote('h')).toEqual({ note: null, canEdit: false, limit: 2000 });
});

it('throws the refusal of smart reading with its code and status', async () => {
  stubMemoryFetch(() => ({ status: 409, json: { code: 'journals_unavailable', error: 'This Relay does not keep session journals.' } }));
  const client = new RemoteHostClient('https://relay.example/u/tenant/');
  await expect(client.setSmartReading('host', 'codex', true)).rejects.toMatchObject({ code: 'journals_unavailable', status: 409 });
});

it('sends one request id with each attach, child attach, historical attach, takeover and create, and a new one each time', async () => {
  const seen: Array<{ path: string; id: string | null }> = [];
  stubMemoryFetch(({ path, headers }) => { seen.push({ path, id: headers.get(SESSION_REQUEST_ID_HEADER) }); return { json: { agentId: 'a', nativeSessionId: 'n' } }; });
  const client = new SessionDirectoryClient('https://relay.example/', fetch, 'studio');
  await client.attach('codex', 'native');
  await client.attach('codex', 'native', undefined, 'owner-token');
  await client.attachChild('codex', 'parent', 'native');
  await client.attachHistorical('codex', 'native', 'role');
  await client.create('codex', 'operation', {});
  expect(seen.map(call => call.path)).toEqual(['attach', 'attach', 'child/attach', 'history/attach', 'create'].map(path => `/v1/remote/hosts/studio/${path}`));
  expect(seen.every(call => isSessionRequestId(call.id) && call.id!.startsWith('req-'))).toBe(true);
  expect(new Set(seen.map(call => call.id)).size).toBe(5);
});

it('sends no request id with a read', async () => {
  const seen: Array<string | null> = [];
  stubMemoryFetch(({ headers }) => { seen.push(headers.get(SESSION_REQUEST_ID_HEADER)); return { json: { items: [], hasMore: false, revision: '1' } }; });
  await new SessionDirectoryClient('https://relay.example/', fetch, 'studio').list('codex');
  expect(seen).toEqual([null]);
});

it('keeps the request id of a failed open: the Relay\'s when it named one, else the one the page sent, with the Host it was sent to', async () => {
  let sent = '';
  const answers: unknown[] = [{ code: 'host_timeout', error: 'Slow.' }, { code: 'host_timeout', error: 'Slow.', requestId: 'req-relay' }];
  stubMemoryFetch(({ headers }) => { sent = headers.get(SESSION_REQUEST_ID_HEADER)!; return { status: 504, json: answers.shift() }; });
  const client = new SessionDirectoryClient('https://relay.example/', fetch, 'studio');
  const first = await client.attach('codex', 'native').catch(error => error);
  expect(first).toMatchObject({ code: 'host_timeout', requestId: sent, hostId: 'studio' });
  expect(await client.attach('codex', 'native').catch(error => error)).toMatchObject({ requestId: 'req-relay' });
});

it('reads and reports session incidents through the Host routes, and treats a missing Relay leg as none', async () => {
  const requests: Array<{ method: string; path: string; body: string }> = [];
  const incident = JSON.parse(readFileSync(new URL('../../../agent-remote-protocol/src/fixtures/session-incident.v1.json', import.meta.url), 'utf8')).incident;
  stubMemoryFetch(({ method, path, body }) => {
    requests.push({ method, path, body });
    if (path.endsWith('/request-legs/req-gone')) return { status: 404, json: { error: 'No such request.' } };
    if (path.endsWith('/incidents') && method === 'GET') return { json: { incidents: [] } };
    if (path.endsWith('/incidents/stats')) return { json: { windowMs: 86400000, opens: 0, succeeded: 0, hangs: 0, topCodes: [] } };
    if (path.endsWith('/incidents') && method === 'POST') return { json: { id: 'inc-m1abc2de-7f3a', trigger: 'manual', capturedAt: 1, code: 'manual_report', repeats: 0 } };
    return { json: incident };
  });
  const client = new RemoteHostClient('https://relay.example/u/tenant/');
  const base = '/u/tenant/v1/remote/hosts/host%2Fone';
  expect(await client.incidents('host/one')).toEqual({ incidents: [] });
  expect(await client.incidentStats('host/one')).toMatchObject({ opens: 0 });
  expect(await client.incident('host/one', 'inc-m1abc2de-7f3a')).toEqual(incident);
  expect(await client.reportIncident('host/one', { requestId: 'req-one' })).toMatchObject({ id: 'inc-m1abc2de-7f3a' });
  expect(await client.requestLeg('host/one', 'req-gone')).toBeUndefined();
  expect(requests).toEqual([
    { method: 'GET', path: `${base}/incidents`, body: '' },
    { method: 'GET', path: `${base}/incidents/stats`, body: '' },
    { method: 'GET', path: `${base}/incidents/inc-m1abc2de-7f3a`, body: '' },
    { method: 'POST', path: `${base}/incidents`, body: '{"requestId":"req-one"}' },
    { method: 'GET', path: `${base}/request-legs/req-gone`, body: '' },
  ]);
});

it('opens an ended session read-only, and words a missing folder and a missing history in the reader\'s language, not the Relay\'s', async () => {
  const bodies: unknown[] = [];
  let answer: { status: number; json: unknown } = { status: 200, json: { agentId: 'a', nativeSessionId: 'n' } };
  stubMemoryFetch(({ body }) => { bodies.push(JSON.parse(body)); return answer; });
  const directory = new SessionDirectoryClient('https://relay.example', undefined, 'host');
  await directory.attachEnded('codex', 'n');
  expect(bodies).toEqual([{ providerId: 'codex', nativeSessionId: 'n', readOnly: true }]);
  const zh = translator('zh');
  answer = { status: 410, json: { code: 'workspace_missing', error: 'The working directory of this session no longer exists on its computer, so it cannot be resumed there.' } };
  expect(errorWords(await directory.attach('codex', 'n').catch(error => error), zh)).toBe('它的工作目录已不存在，无法在那里继续这段会话。');
  answer = { status: 404, json: { code: 'session_history_unavailable', error: 'No history.' } };
  const lost = await directory.attachEnded('codex', 'n').catch(error => error);
  expect(sessionHistoryUnavailable(lost)).toBe(true);
  expect(errorWords(lost, zh)).toBe('这个子会话已结束，没有保留它的记录，所以无法打开。');
  answer = { status: 403, json: { code: 'local_execution_policy', error: 'The Controller workspace policy does not allow this session. Check its local workspace settings.' } };
  expect(errorWords(await directory.attach('codex', 'n').catch(error => error), zh)).toBe('The Controller workspace policy does not allow this session. Check its local workspace settings.');
});
