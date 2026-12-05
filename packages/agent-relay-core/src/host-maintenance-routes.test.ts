import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { createHostMaintenanceRoutes } from './host-maintenance-routes.js';
import { routeFixture } from './test-utils/route-fixture.js';

const fixture = JSON.parse(readFileSync(new URL('../../agent-remote-protocol/src/fixtures/host-maintenance.v1.json', import.meta.url), 'utf8'));
const endProgram = JSON.parse(readFileSync(new URL('../../agent-remote-protocol/src/fixtures/host-maintenance-end-program.v1.json', import.meta.url), 'utf8'));
const base = '/v1/remote/hosts/h1/maintenance';
const setup = (capable = true) => {
  const run = routeFixture();
  if (capable) { run.host.maintenance = true; run.host.endProgram = true; }
  return { ...run, route: createHostMaintenanceRoutes({ access: run.access, rpc: run.rpc }) };
};
const routes: Array<[string, string, unknown, string, unknown, number]> = [
  ['GET', 'status', undefined, '/remote/maintenance/status', fixture.status, 200],
  ['GET', 'history', undefined, '/remote/maintenance/history', fixture.history, 200],
  ['POST', 'restart', fixture.restartRequest, '/remote/maintenance/restart', fixture.restartAccepted, 202],
  ['POST', 'end-process', fixture.endProcessByPid, '/remote/maintenance/end-process', fixture.endProcessResult, 200],
  ['POST', 'end-program', endProgram.request, '/remote/maintenance/end-program', endProgram.result, 200],
  ['POST', 'diagnostics', {}, '/remote/maintenance/diagnostics', fixture.bundle, 200],
];

describe('the maintenance actions of a Host', () => {
  it.each(routes)('forwards %s %s to the Controller and returns its answer', async (method, action, body, hostPath, answer, status) => {
    const run = setup();
    run.answerWith(() => ({ status, body: JSON.stringify(answer) }));
    await expect(run.call(run.route, method, `${base}/${action}`, body)).resolves.toEqual({ status, body: answer });
    expect(run.calls).toEqual([{ method, path: hostPath, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }]);
  });

  it('passes a status read that records itself on to the Controller', async () => {
    const run = setup();
    run.answerWith(() => ({ status: 200, body: JSON.stringify(fixture.status) }));
    await run.call(run.route, 'GET', `${base}/status?record=1`);
    expect(run.calls).toEqual([{ method: 'GET', path: '/remote/maintenance/status?record=1' }]);
  });

  it('passes on only the two fixed flags of a status read, and no other query', async () => {
    const run = setup();
    run.answerWith(() => ({ status: 200, body: JSON.stringify(fixture.status) }));
    await run.call(run.route, 'GET', `${base}/status?watch=1&record=1&path=/etc/passwd`);
    await run.call(run.route, 'GET', `${base}/status?watch=1`);
    expect(run.calls).toEqual([{ method: 'GET', path: '/remote/maintenance/status?record=1&watch=1' }, { method: 'GET', path: '/remote/maintenance/status?watch=1' }]);
  });

  it('never gives a guest the programs of the machine: the status, with its program names, is the owner\'s alone', async () => {
    const run = setup();
    run.answerWith(() => ({ status: 200, body: JSON.stringify(fixture.status) }));
    await expect(run.call(run.route, 'GET', `${base}/status?watch=1`, undefined, 'guest')).rejects.toMatchObject({ status: 403 });
    expect(run.calls).toEqual([]);
  });

  it('is the owner\'s: a guest of the Host is refused before the Controller is asked', async () => {
    const run = setup();
    for (const [method, action, body] of routes) await expect(run.call(run.route, method, `${base}/${action}`, body, 'guest')).rejects.toMatchObject({ status: 403, code: 'owner_required' });
    expect(run.calls).toEqual([]);
  });

  it('answers 501 unsupported_command, without asking the Controller, when it did not declare maintenance', async () => {
    const run = setup(false);
    for (const [method, action, body] of routes) await expect(run.call(run.route, method, `${base}/${action}`, body)).rejects.toMatchObject({ status: 501, code: 'unsupported_command' });
    expect(run.calls).toEqual([]);
  });

  it('answers 501 for ending a program, and only that, when the Controller declared maintenance without it', async () => {
    const run = setup();
    run.host.endProgram = undefined;
    run.answerWith(() => ({ status: 200, body: JSON.stringify(fixture.history) }));
    await expect(run.call(run.route, 'POST', `${base}/end-program`, endProgram.request)).rejects.toMatchObject({ status: 501, code: 'unsupported_command' });
    expect(run.calls).toEqual([]);
    await expect(run.call(run.route, 'GET', `${base}/history`)).resolves.toMatchObject({ status: 200 });
  });

  it('forwards the refusals of ending a program as they are, and a result that does not add up as 502', async () => {
    const run = setup();
    run.answerWith(() => ({ status: 409, body: JSON.stringify(endProgram.refusal) }));
    await expect(run.call(run.route, 'POST', `${base}/end-program`, endProgram.request)).resolves.toEqual({ status: 409, body: endProgram.refusal });
    run.answerWith(() => ({ status: 200, body: JSON.stringify({ ...endProgram.result, stopped: 9 }) }));
    await expect(run.call(run.route, 'POST', `${base}/end-program`, endProgram.request)).rejects.toMatchObject({ status: 502 });
  });

  it('takes only a group key to end a program: no pid, name, path or signal', async () => {
    const run = setup();
    for (const body of [{ pid: 4242 }, { group: 'Google Chrome' }, { group: 'a3f9c2d10', signal: 'SIGKILL' }, {}]) await expect(run.call(run.route, 'POST', `${base}/end-program`, body)).rejects.toMatchObject({ status: 400 });
    expect(run.calls).toEqual([]);
  });

  it('refuses a request that is not a named action with its fixed shape, before the Controller is asked', async () => {
    const run = setup();
    await expect(run.call(run.route, 'POST', `${base}/end-process`, { pid: 5151, signal: 'SIGKILL' })).rejects.toMatchObject({ status: 400, code: 'invalid_request' });
    await expect(run.call(run.route, 'POST', `${base}/end-process`, { command: 'rm -rf /' })).rejects.toMatchObject({ status: 400 });
    await expect(run.call(run.route, 'POST', `${base}/restart`, { operationId: 'x', command: 'ls' })).rejects.toMatchObject({ status: 400 });
    await expect(run.call(run.route, 'POST', `${base}/diagnostics`, { path: '/etc/passwd' })).rejects.toMatchObject({ status: 400 });
    await expect(run.call(run.route, 'POST', `${base}/shell`, { command: 'ls' })).resolves.toBeUndefined();
    await expect(run.call(run.route, 'GET', `${base}/restart`)).resolves.toMatchObject({ status: 405 });
    await expect(run.call(run.route, 'POST', `${base}/status`, {})).resolves.toMatchObject({ status: 405 });
    expect(run.calls).toEqual([]);
  });

  it('returns a Controller refusal as it is and replaces any other failure with 502', async () => {
    const run = setup();
    run.answerWith(() => ({ status: 409, body: JSON.stringify(fixture.refusal) }));
    await expect(run.call(run.route, 'POST', `${base}/restart`, fixture.restartRequest)).resolves.toEqual({ status: 409, body: fixture.refusal });
    run.answerWith(() => ({ status: 409, body: JSON.stringify({ code: 'x', error: 'leaked /Users/me', env: {} }) }));
    await expect(run.call(run.route, 'POST', `${base}/restart`, fixture.restartRequest)).rejects.toMatchObject({ status: 502, code: 'invalid_host_response' });
  });

  it('answers 502 for a success that is not the public shape', async () => {
    const run = setup();
    run.answerWith(() => ({ status: 200, body: JSON.stringify({ ...fixture.status, env: { TOKEN: 'x' } }) }));
    await expect(run.call(run.route, 'GET', `${base}/status`)).rejects.toMatchObject({ status: 502, code: 'invalid_host_response' });
    run.answerWith(() => ({ status: 200, body: 'not json' }));
    await expect(run.call(run.route, 'GET', `${base}/history`)).rejects.toMatchObject({ status: 502 });
  });

  it('withholds the Controller\'s answer when the connection no longer belongs to the owner', async () => {
    const run = setup();
    run.answerWith(() => ({ status: 200, body: JSON.stringify(fixture.status) }));
    await expect(run.call(run.route, 'GET', `${base}/status`, undefined, 'owner', 'guest')).rejects.toMatchObject({ status: 403 });
  });
});
