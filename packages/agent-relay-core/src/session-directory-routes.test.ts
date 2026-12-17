import { describe, expect, it } from 'vitest';

import { createSessionDirectoryRoutes } from './session-directory-routes.js';
import { routeFixture } from './test-utils/route-fixture.js';

const referencing = [{ providerId: 'codex', displayName: 'Codex', sessionReferences: true as const }];
const setup = () => {
  const run = routeFixture({ providers: referencing });
  const route = createSessionDirectoryRoutes({ access: run.access, brokerState: run.state, rpc: run.rpc, waitForCreation: async () => { throw new Error('unused'); },
    userMutation: (() => { throw new Error('unused'); }) as never, sharedCatalog: async () => ({ status: 200, body: '{}' }) });
  return { ...run, route };
};

describe('session references', () => {
  const edit = (target: string, action = 'add') => ({ providerId: 'codex', nativeSessionId: 'mine', action, target: { providerId: 'codex', nativeSessionId: target } });

  it('lets a guest add a reference only to a session it may open, and asks the Controller for nothing else', async () => {
    const run = setup();
    run.bind('a-mine', 'mine', 'guest'); run.bind('a-theirs', 'theirs', 'owner');
    await expect(run.call(run.route, 'POST', '/v1/remote/hosts/h1/session/refs', edit('theirs'), 'guest')).rejects.toMatchObject({ status: 403, code: 'session_forbidden' });
    expect(run.calls).toEqual([]);
    await run.call(run.route, 'POST', '/v1/remote/hosts/h1/session/refs', edit('mine'), 'guest');
    expect(run.calls).toHaveLength(1);
  });

  it('lets a guest remove a reference to a session it cannot open, and the owner add any', async () => {
    const run = setup();
    run.bind('a-mine', 'mine', 'guest'); run.bind('a-theirs', 'theirs', 'owner');
    await run.call(run.route, 'POST', '/v1/remote/hosts/h1/session/refs', edit('theirs', 'remove'), 'guest');
    await run.call(run.route, 'POST', '/v1/remote/hosts/h1/session/refs', { ...edit('theirs'), nativeSessionId: 'theirs' }, 'owner');
    expect(run.calls.map(call => JSON.parse(call.body!).action)).toEqual(['remove', 'add']);
  });

  it('refuses a guest the references of a session it did not create', async () => {
    const run = setup();
    run.bind('a-theirs', 'theirs', 'owner');
    await expect(run.call(run.route, 'GET', '/v1/remote/hosts/h1/session/refs?providerId=codex&nativeSessionId=theirs', undefined, 'guest')).rejects.toMatchObject({ status: 403 });
    expect(run.calls).toEqual([]);
  });
});

describe('the request id of a page', () => {
  const open = async (action: string, headers: Record<string, string>) => {
    const run = routeFixture({ providers: referencing });
    const offered: unknown[] = [];
    const route = createSessionDirectoryRoutes({ access: run.access, brokerState: run.state, rpc: run.rpc, waitForCreation: async operation => operation,
      userMutation: (async (_host: unknown, _action: string, _body: unknown, _subject: unknown, requestId: unknown) => { offered.push(requestId); return run.bind('a1', 'n1'); }) as never,
      sharedCatalog: async () => ({ status: 200, body: '{}' }) });
    const request = new Request(`https://relay.example/v1/remote/hosts/h1/${action}`, { method: 'POST', headers, body: JSON.stringify({ providerId: 'codex', nativeSessionId: 'n1' }) });
    await route(request, { principalSubject: () => 'owner' } as never, new URL(request.url), 'owner');
    return offered;
  };

  it.each(['attach', 'child/attach', 'create'])('is offered to the %s the page asked for', async action => {
    expect(await open(action, { 'x-arc-request-id': 'remote-web-abc-1' })).toEqual(['remote-web-abc-1']);
  });

  it('is absent when the page sent none', async () => {
    expect(await open('attach', {})).toEqual([undefined]);
  });
});

it('refuses a direct send to an isolated Team seat while another session remains available', async () => {
  const run = setup();
  run.host.providers = [{ providerId: 'codex', displayName: 'Codex', sessionCommands: true }];
  run.state.teams = [{ members: [{ hostId: 'h1', providerId: 'codex', nativeSessionId: 'held' }] } as never];
  run.state.teamHolds = [{ hostId: 'h1', generation: 2, phase: 'fenced' }];
  const send = (id: string) => run.call(run.route, 'POST', '/v1/remote/hosts/h1/session/call',
    { request: { command: 'send', target: 'h1/codex/' + id, text: 'Fixture' } });
  await expect(send('held')).rejects.toMatchObject({ status: 409, code: 'team_maintenance' });
  expect(run.calls).toHaveLength(0);
  await expect(send('other')).resolves.toMatchObject({ status: 200 });
  expect(run.calls).toHaveLength(1);
});
