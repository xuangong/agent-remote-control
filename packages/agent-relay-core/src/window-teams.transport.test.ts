import { createServer, type Server } from 'node:http';
import { createHash } from 'node:crypto';
import { createWindowView, type WorkspaceWindow } from '@orchardworks/agent-remote-protocol';
import { afterEach, expect, it } from 'vitest';
import { createRelayState, emptyRelayState } from './state.js';
import { createWindowWorkspaces } from './window-workspaces.js';
import { handleWindowRequest } from './window-routes.js';

/** The team invariant over a real HTTP server and the Relay's window routes: a page moves a chief, and a member alone is refused. */
const auth = { origin: 'https://relay.example', issuer: 'https://gateway.example', secret: 'window-teams-transport-secret-0123456789012' };
const botId = (name: string) => 'b_' + createHash('sha256').update(name).digest('hex').slice(0, 32);
const servers: Server[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }))); });

async function relayWithTeam() {
  const initial = emptyRelayState(auth);
  const group = (id: string, names: string[]): WorkspaceWindow => ({ schemaVersion: 3, id, title: id, revision: 0, selectedPrimaryViewId: names[0]!, selectedViewId: names[0]!,
    views: names.map(name => createWindowView(name, { hostId: 'host', providerId: 'claude', nativeSessionId: `${id}-${name}`, title: name }, 'primary')) });
  const row = (id: string, names: string[], rank: string) => ({ subject: 'alice', id, window: group(id, names), generation: 1, receipts: [],
    bots: { rank, members: Object.fromEntries(names.map(name => [name, { botId: botId(name) }])) } });
  initial.workspaceWindows = [row('team', ['atlas', 'scout'], 'm'), row('other', ['solo'], 'n')];
  const record = (name: string, chief?: string) => ({ subject: 'alice', botId: botId(name), name: name[0]!.toUpperCase() + name.slice(1),
    chief: chief ? { kind: 'bot' as const, botId: botId(chief) } : { kind: 'person' as const }, createdAt: 1, updatedAt: 1 });
  initial.bots = [record('atlas'), record('scout', 'atlas'), record('solo')];
  const state = createRelayState(auth, { initial, async commit() {} }, () => {}, () => {});
  const service = createWindowWorkspaces(state, () => true, () => Date.now());
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const request = new Request('http://localhost' + req.url, { method: req.method, headers: { 'content-type': 'application/json' }, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) });
    const response = await handleWindowRequest(service, request, { subject: 'alice' });
    res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(await response.text());
  });
  servers.push(server); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/windows`;
  const call = async (path: string, body?: unknown) => { const response = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() as any }; };
  return { call, service };
}
const views = (group: { window: { views: { id: string }[] } }) => group.window.views.map(view => view.id).sort();

it('moves a chief with its team through the Relay and refuses a staff bot alone with the reason', async () => {
  const { call } = await relayWithTeam();
  const move = (viewId: string) => call('/team/transfer', { operationId: `move-${viewId}`, issuedAt: Date.now(), baseRevision: 0, target: 'other', targetRevision: 0, viewId });
  const refused = await move('scout');
  expect(refused.body.result).toMatchObject({ status: 'rejected', code: 'team_member_moves_with_chief' });
  expect(refused.body.result.message).toContain('Atlas');
  expect(views((await call('/team')).body)).toEqual(['atlas', 'scout']);
  const moved = await move('atlas');
  expect(moved.body.result.status).toBe('committed');
  expect(views(moved.body.groups.other)).toEqual(['atlas', 'scout', 'solo']);
  expect(views(moved.body.groups.team)).toEqual([]);
  expect(moved.body.groups.other.bots.members.scout).toMatchObject({ botId: botId('scout'), chief: botId('atlas') });
}, 10000);
