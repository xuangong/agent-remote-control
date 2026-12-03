import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { createHostServiceRoutes } from './host-service-routes.js';
import { createRequestLegs } from './request-legs.js';
import { routeFixture } from './test-utils/route-fixture.js';

const fixture = JSON.parse(readFileSync(new URL('../../agent-remote-protocol/src/fixtures/session-incident.v1.json', import.meta.url), 'utf8'));
const setup = () => {
  const run = routeFixture();
  const legs = createRequestLegs({ now: () => 1_000 });
  return { ...run, legs, route: createHostServiceRoutes({ access: run.access, brokerState: run.state, rpc: run.rpc, requestLegs: legs }) };
};

describe('the VS Code tunnel of a Host', () => {
  it('is the owner\'s: a guest of the Host is refused before the Controller is asked', async () => {
    const run = setup();
    await expect(run.call(run.route, 'GET', '/v1/remote/hosts/h1/vscode-tunnel', undefined, 'guest')).rejects.toMatchObject({ status: 403, code: 'owner_required' });
    await expect(run.call(run.route, 'POST', '/v1/remote/hosts/h1/vscode-tunnel/start', { acceptLicense: true }, 'guest')).rejects.toMatchObject({ status: 403 });
    expect(run.calls).toEqual([]);
  });

  it('reads with GET and starts or stops with POST only, and asks the Controller for nothing otherwise', async () => {
    const run = setup();
    await expect(run.call(run.route, 'POST', '/v1/remote/hosts/h1/vscode-tunnel', {})).resolves.toMatchObject({ status: 405 });
    await expect(run.call(run.route, 'GET', '/v1/remote/hosts/h1/vscode-tunnel/stop')).resolves.toMatchObject({ status: 405 });
    await expect(run.call(run.route, 'DELETE', '/v1/remote/hosts/h1/vscode-tunnel')).resolves.toMatchObject({ status: 405 });
    expect(run.calls).toEqual([]);
    await expect(run.call(run.route, 'GET', '/v1/remote/hosts/h1/vscode-tunnel')).resolves.toMatchObject({ status: 200 });
    await expect(run.call(run.route, 'POST', '/v1/remote/hosts/h1/vscode-tunnel/stop', {})).resolves.toMatchObject({ status: 200 });
    expect(run.calls.map(call => `${call.method} ${call.path}`)).toEqual(['GET /remote/vscode-tunnel', 'POST /remote/vscode-tunnel/stop']);
  });

  it('starts only after the license terms are accepted', async () => {
    const run = setup();
    await expect(run.call(run.route, 'POST', '/v1/remote/hosts/h1/vscode-tunnel/start', {})).resolves.toMatchObject({ status: 400 });
    expect(run.calls).toEqual([]);
  });

  it('withholds the Controller\'s answer when the connection no longer belongs to the owner', async () => {
    const run = setup();
    await expect(run.call(run.route, 'GET', '/v1/remote/hosts/h1/vscode-tunnel', undefined, 'owner', 'guest')).rejects.toMatchObject({ status: 403 });
    expect(run.calls).toHaveLength(1);
  });

  it('withholds the Controller\'s answer when the Host was removed while it answered', async () => {
    const run = setup();
    run.answerWith(() => { run.state.hosts.delete('h1'); return { status: 200, body: '{}' }; });
    await expect(run.call(run.route, 'GET', '/v1/remote/hosts/h1/vscode-tunnel')).rejects.toMatchObject({ status: 404, code: 'host_not_found' });
  });
});

describe('the session incidents of a Host', () => {
  const served = () => { const run = setup(); run.host.incidents = true; return run; };
  const id = fixture.summary.id as string;
  const routes: Array<[string, string, string, unknown]> = [
    ['GET', '/v1/remote/hosts/h1/incidents', '/remote/incidents', { incidents: [fixture.summary] }],
    ['GET', '/v1/remote/hosts/h1/incidents/stats', '/remote/incidents/stats', fixture.stats],
    ['GET', `/v1/remote/hosts/h1/incidents/${id}`, `/remote/incidents/${id}`, fixture.incident],
  ];

  it.each(routes)('forwards %s %s to the Host and returns its answer', async (method, path, hostPath, answer) => {
    const run = served();
    run.answerWith(() => ({ status: 200, body: JSON.stringify(answer) }));
    await expect(run.call(run.route, method, path)).resolves.toEqual({ status: 200, body: answer });
    expect(run.calls).toEqual([{ method, path: hostPath }]);
  });

  it('forwards a manual report as the body of the Host request', async () => {
    const run = served();
    run.answerWith(() => ({ status: 200, body: JSON.stringify(fixture.summary) }));
    await expect(run.call(run.route, 'POST', '/v1/remote/hosts/h1/incidents', fixture.report)).resolves.toEqual({ status: 200, body: fixture.summary });
    expect(run.calls).toEqual([{ method: 'POST', path: '/remote/incidents', body: JSON.stringify(fixture.report) }]);
  });

  it('refuses a report that is not the public shape before the Host is asked', async () => {
    const run = served();
    await expect(run.call(run.route, 'POST', '/v1/remote/hosts/h1/incidents', { requestId: 'req-1', prompt: 'hello' })).rejects.toMatchObject({ status: 400, code: 'invalid_request' });
    await expect(run.call(run.route, 'POST', '/v1/remote/hosts/h1/incidents', { requestId: 'not valid!' })).rejects.toMatchObject({ status: 400 });
    expect(run.calls).toEqual([]);
  });

  it('is the owner\'s: a guest of the Host is refused before the Host is asked', async () => {
    const run = served();
    for (const [method, path] of routes) await expect(run.call(run.route, method, path, undefined, 'guest')).rejects.toMatchObject({ status: 403, code: 'owner_required' });
    await expect(run.call(run.route, 'POST', '/v1/remote/hosts/h1/incidents', fixture.report, 'guest')).rejects.toMatchObject({ status: 403 });
    expect(run.calls).toEqual([]);
  });

  it('withholds the Host\'s answer when the connection no longer belongs to the owner', async () => {
    const run = served();
    run.answerWith(() => ({ status: 200, body: JSON.stringify(fixture.stats) }));
    await expect(run.call(run.route, 'GET', '/v1/remote/hosts/h1/incidents/stats', undefined, 'owner', 'guest')).rejects.toMatchObject({ status: 403 });
  });

  it('answers 501 unsupported_command, without asking the Controller, when it did not advertise incidents', async () => {
    const run = setup();
    for (const [method, path] of routes) await expect(run.call(run.route, method, path)).rejects.toMatchObject({ status: 501, code: 'unsupported_command' });
    await expect(run.call(run.route, 'POST', '/v1/remote/hosts/h1/incidents', fixture.report)).rejects.toMatchObject({ status: 501, code: 'unsupported_command' });
    expect(run.calls).toEqual([]);
  });

  it('answers 502 invalid_host_response for a success that is not the public shape', async () => {
    const run = served();
    for (const [, path] of routes) {
      run.answerWith(() => ({ status: 200, body: JSON.stringify({ prompt: 'leaked' }) }));
      await expect(run.call(run.route, 'GET', path)).rejects.toMatchObject({ status: 502, code: 'invalid_host_response' });
    }
    run.answerWith(() => ({ status: 200, body: 'not json' }));
    await expect(run.call(run.route, 'GET', '/v1/remote/hosts/h1/incidents')).rejects.toMatchObject({ status: 502 });
    run.answerWith(() => ({ status: 500, body: '{}' }));
    await expect(run.call(run.route, 'GET', '/v1/remote/hosts/h1/incidents')).rejects.toMatchObject({ status: 502 });
  });

  it('returns the Host\'s own 4xx answer, such as an unknown incident', async () => {
    const run = served();
    run.answerWith(() => ({ status: 404, body: '{"code":"incident_unknown"}' }));
    await expect(run.call(run.route, 'GET', `/v1/remote/hosts/h1/incidents/${id}`)).resolves.toEqual({ status: 404, body: { code: 'incident_unknown' } });
  });

  it('knows no other method or path under incidents', async () => {
    const run = served();
    await expect(run.call(run.route, 'POST', '/v1/remote/hosts/h1/incidents/stats', {})).resolves.toMatchObject({ status: 405 });
    await expect(run.call(run.route, 'DELETE', '/v1/remote/hosts/h1/incidents')).resolves.toMatchObject({ status: 405 });
    await expect(run.call(run.route, 'GET', '/v1/remote/hosts/h1/incidents/..%2Fx')).resolves.toBeUndefined();
    await expect(run.call(run.route, 'GET', '/v1/remote/hosts/h1/incidents/short')).resolves.toBeUndefined();
    expect(run.calls).toEqual([]);
  });
});

describe('the request legs of the Relay', () => {
  it('returns the stored leg to the owner, with no Controller capability needed', async () => {
    const run = setup();
    run.legs.sent('h1', 'req-1', '/remote/attach');
    await expect(run.call(run.route, 'GET', '/v1/remote/hosts/h1/request-legs/req-1')).resolves.toEqual({ status: 200,
      body: { requestId: 'req-1', hostId: 'h1', kind: 'attach', startedAt: 1_000, outcome: 'pending', events: [{ atMs: 0, event: 'rpc_sent' }] } });
    expect(run.calls).toEqual([]);
  });

  it('answers 404 request_leg_unknown for a request it does not hold or a malformed id', async () => {
    const run = setup();
    await expect(run.call(run.route, 'GET', '/v1/remote/hosts/h1/request-legs/req-2')).rejects.toMatchObject({ status: 404, code: 'request_leg_unknown' });
    await expect(run.call(run.route, 'GET', '/v1/remote/hosts/h1/request-legs/bad%20id')).rejects.toMatchObject({ status: 404, code: 'request_leg_unknown' });
  });

  it('is the owner\'s and read only', async () => {
    const run = setup();
    run.legs.sent('h1', 'req-1', '/remote/attach');
    await expect(run.call(run.route, 'GET', '/v1/remote/hosts/h1/request-legs/req-1', undefined, 'guest')).rejects.toMatchObject({ status: 403, code: 'owner_required' });
    await expect(run.call(run.route, 'POST', '/v1/remote/hosts/h1/request-legs/req-1', {})).resolves.toMatchObject({ status: 405 });
  });
});
