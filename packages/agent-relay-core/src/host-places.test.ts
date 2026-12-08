import { describe, expect, it } from 'vitest';
import { HOST_NOTE_LIST_LIMIT } from '@orchardworks/agent-remote-protocol';
import type { Host } from './broker-types.js';
import { createHostPlaces, PLACES_DETAIL_LIMIT, PLACES_FOLDER_LIMIT, PLACES_WORKSPACE_LIMIT } from './host-places.js';
import { RELAY_SOCKET_OPEN } from './transport.js';

// Hosts and their Controllers are stubs: each answers the paths the real Controller serves.
const host = (id: string, extra: Partial<Host> = {}) => ({ id, name: id.toUpperCase(), providers: [{ providerId: 'claude' }, { providerId: 'codex' }], tasks: 1, hostStatus: true, ready: true,
  socket: { readyState: RELAY_SOCKET_OPEN }, ...extra }) as unknown as Host;
const status = { sampledAt: 1, sessions: { running: 2, waiting: 0, idle: 1, failed: 0 }, cpu: { cores: 8, usage: 0.4 }, memory: { total: 100, used: 60 },
  processes: [{ kind: 'session', label: 'claude', cpu: 0.5, memory: 10 }] };

function stack(hosts: Host[], answers: Record<string, (call: { method: string; body?: any }) => { status: number; value: unknown }> = {}) {
  const calls: string[] = [];
  const rpc = async (target: Host, method: 'GET' | 'POST', path: string, _session?: string, body?: string) => {
    calls.push(`${target.id} ${method} ${path}`);
    const [route] = path.split('?'), answer = answers[`${target.id} ${route}`] ?? answers[route!];
    const result = answer ? answer({ method, ...(body ? { body: JSON.parse(body) } : {}) }) : { status: 404, value: { error: 'unknown' } };
    return { status: result.status, body: JSON.stringify(result.value) };
  };
  return { places: createHostPlaces({ hosts: () => hosts, rpc: rpc as never }), calls };
}
const workspaces = { '/remote/workspaces': () => ({ status: 200, value: { workspaces: [{ id: 'w1', path: '/work' }, { id: 'w2', path: '/code' }] } }),
  '/remote/workspace-folders': () => ({ status: 200, value: { folders: [{ name: 'shop', path: '/work/shop' }, { name: 'docs', path: '/work/docs' }] } }),
  '/remote/host-status': () => ({ status: 200, value: status }) };

describe('list_hosts', () => {
  it('names a Host as its owner named it, and otherwise as the machine reports it', async () => {
    const { places } = stack([host('mac', { customName: 'Main Mac' } as Partial<Host>), host('pc')], workspaces);
    expect((await places.list()).map(place => place.name)).toEqual(['Main Mac', 'PC']);
    expect(places.name('mac')).toBe('Main Mac');
  });


  it('includes each Host\'s note, offline Hosts too, cut at the list limit with a mark, and none for a Host without one', async () => {
    const note = (text: string) => ({ edits: [{ version: 1, at: 1, by: { kind: 'person' as const }, text }] });
    const long = 'z'.repeat(HOST_NOTE_LIST_LIMIT + 40);
    const { places } = stack([host('mac', { note: note('Front-end repos under ~/work, use Claude.') }), host('big', { note: note(long) }), host('off', { ready: false, note: note('Small memory.') }), host('plain')], workspaces);
    const listed = Object.fromEntries((await places.list()).map(place => [place.id, place.note]));
    expect(listed).toEqual({ mac: { text: 'Front-end repos under ~/work, use Claude.' }, big: { text: 'z'.repeat(HOST_NOTE_LIST_LIMIT), truncated: true }, off: { text: 'Small memory.' }, plain: undefined });
    expect((await places.list()).find(place => place.id === 'plain')).not.toHaveProperty('note');
  });
  it('keeps a note when the list is filtered and ranked', async () => {
    const note = { edits: [{ version: 1, at: 1, by: { kind: 'person' as const }, text: 'Use Codex.' }] };
    const { places } = stack([host('mac', { note })], workspaces);
    expect((await places.list({ provider: 'codex' }))[0]).toMatchObject({ id: 'mac', note: { text: 'Use Codex.' } });
  });
  it('shows each Host with its CLIs, load, running sessions and workspaces with their folders, and none of the process list', async () => {
    const { places } = stack([host('mac')], workspaces);
    expect(await places.list()).toEqual([{ id: 'mac', name: 'MAC', online: true, providers: ['claude', 'codex'], cpu: { usage: 0.4, cores: 8 }, memory: { used: 60, total: 100 }, sessions: 2, load: 'idle',
      workspaces: [{ path: '/work', folders: ['/work/shop', '/work/docs'] }, { path: '/code', folders: ['/work/shop', '/work/docs'] }] }]);
  });
  it('lists an offline Host without asking it, leaves out a part the Controller does not answer, and skips Hosts that run no bots', async () => {
    const { places, calls } = stack([host('off', { ready: false }), host('old', { tasks: undefined }), host('quiet')], { '/remote/workspaces': workspaces['/remote/workspaces'] });
    expect(await places.list()).toEqual([
      { id: 'quiet', name: 'QUIET', online: true, providers: ['claude', 'codex'], workspaces: [{ path: '/work', folders: [] }, { path: '/code', folders: [] }] },
      { id: 'off', name: 'OFF', online: false, providers: ['claude', 'codex'] }]);
    expect(calls.some(call => call.startsWith('off ') || call.startsWith('old '))).toBe(false);
  });
  it('is bounded in detail: every Host is listed, the eight online first are read for load and workspaces, five workspaces and twenty folders each', async () => {
    const many = Array.from({ length: 12 }, (_, index) => host(`h${index}`, index < 4 ? { ready: false } : {}));
    const roots = Array.from({ length: 9 }, (_, index) => ({ id: `w${index}`, path: `/w${index}` })), folders = Array.from({ length: 40 }, (_, index) => ({ name: `f${index}`, path: `/w/f${index}` }));
    const { places } = stack(many, { '/remote/workspaces': () => ({ status: 200, value: { workspaces: roots } }), '/remote/workspace-folders': () => ({ status: 200, value: { folders } }), '/remote/host-status': () => ({ status: 200, value: status }) });
    const listed = await places.list();
    expect(listed).toHaveLength(12);
    expect(listed.filter(place => place.online)).toHaveLength(8);
    expect(listed.slice(0, 8).every(place => place.online && place.workspaces)).toBe(true);
    expect(listed[0]!.workspaces).toHaveLength(PLACES_WORKSPACE_LIMIT);
    expect(listed[0]!.workspaces![0]!.folders).toHaveLength(PLACES_FOLDER_LIMIT);
    expect(PLACES_DETAIL_LIMIT).toBe(8);
  });
  it('reads the load of every online Host but the workspaces of only the first eight', async () => {
    const many = Array.from({ length: 10 }, (_, index) => host(`h${index}`));
    const { places, calls } = stack(many, workspaces);
    const listed = await places.list();
    expect(listed).toHaveLength(10);
    expect(listed[9]).toEqual({ id: 'h9', name: 'H9', online: true, providers: ['claude', 'codex'], cpu: { usage: 0.4, cores: 8 }, memory: { used: 60, total: 100 }, sessions: 2, load: 'idle' });
    expect(calls.filter(call => call.startsWith('h9 '))).toEqual(['h9 GET /remote/host-status']);
  });
});

describe('list_hosts for a system or an agent', () => {
  const loaded = (used: number, cpu: number, running: number) => () => ({ status: 200, value: { ...status, cpu: { cores: 8, usage: cpu }, memory: { total: 100, used }, sessions: { ...status.sessions, running } } });
  const mac = (platform: string) => ({ os: { platform, name: platform === 'darwin' ? 'macOS' : 'Windows', arch: 'arm64', release: platform === 'darwin' ? '25.2.0' : '10.0.26100' }, wsl: false });
  const hosts = [host('mini', { environment: mac('darwin') } as Partial<Host>), host('studio', { environment: mac('darwin') } as Partial<Host>), host('office', { environment: mac('win32'), providers: [{ providerId: 'codex' }] } as Partial<Host>)];
  const answers = { '/remote/workspaces': workspaces['/remote/workspaces'], 'mini /remote/host-status': loaded(96, 0.1, 0), 'studio /remote/host-status': loaded(20, 0.1, 3), 'office /remote/host-status': loaded(38, 0.3, 1) };
  it('marks each online Host idle, busy or overloaded', async () => {
    const { places } = stack(hosts, answers);
    expect(new Map((await places.list()).map(place => [place.id, place.load]))).toEqual(new Map([['mini', 'overloaded'], ['studio', 'idle'], ['office', 'idle']]));
  });
  it('orders the matches by spare capacity, with an overloaded Host last', async () => {
    const { places } = stack(hosts, answers);
    expect((await places.list({ os: 'macos' })).map(place => place.id)).toEqual(['studio', 'mini']);
    expect((await places.list({ provider: 'codex' })).map(place => place.id)).toEqual(['studio', 'office', 'mini']);
  });
});

describe('list_hosts and the system of each Host', () => {
  const mac = { os: { platform: 'darwin', name: 'macOS', arch: 'arm64', release: '25.2.0' }, wsl: false };
  const wsl = { os: { platform: 'linux', name: 'Ubuntu', arch: 'x64', release: '6.6.0-microsoft-standard' }, wsl: true };
  const windows = { os: { platform: 'win32', name: 'Windows', arch: 'x64', release: '10.0.26100' }, wsl: false };
  const hosts = [host('mac', { environment: mac } as Partial<Host>), host('wsl', { environment: wsl } as Partial<Host>), host('win', { environment: windows, ready: false } as Partial<Host>), host('bare')];
  it('carries the system family, name, readable version and architecture, and WSL', async () => {
    const { places } = stack(hosts, workspaces);
    const byId = new Map((await places.list()).map(place => [place.id, place.os]));
    expect(byId.get('mac')).toEqual({ family: 'macos', name: 'macOS', version: '26', arch: 'arm64' });
    expect(byId.get('wsl')).toEqual({ family: 'linux', name: 'Ubuntu', arch: 'x64', wsl: true });
    expect(byId.get('win')).toEqual({ family: 'windows', name: 'Windows', version: '11', arch: 'x64' });
    expect(byId.get('bare')).toBeUndefined();
  });
  it('lists only the Hosts of a system when asked, and no Host of an unknown one', async () => {
    const { places } = stack(hosts, workspaces);
    expect((await places.list({ os: 'linux' })).map(place => place.id)).toEqual(['wsl']);
    expect((await places.list({ os: 'windows' })).map(place => place.id)).toEqual(['win']);
    expect(await places.list({ os: 'macos' })).toHaveLength(1);
  });
});

describe('a folder for a bot', () => {
  it('accepts a folder the Controller opens, and says why when it does not', async () => {
    const { places } = stack([host('mac')], { '/remote/workspace-folders': ({ method }) => method === 'GET' ? { status: 403, value: { code: 'folder_unavailable' } } : { status: 200, value: {} } });
    await expect(places.assertFolder('mac', 'claude', '/etc')).rejects.toThrow('does not open /etc');
    await expect(places.assertFolder('nope', 'claude', '/work')).rejects.toThrow('list_hosts');
  });
  it('asks the Controller about a folder for a move, and reads no answer from an offline Host or an answer of the wrong shape', async () => {
    const repo = { folder: true, repository: { remotes: [{ name: 'origin', repository: 'github.com/orchard/parser' }], changes: 0, branch: { remote: 'origin', state: 'found' } } };
    const { places, calls } = stack([host('mac'), host('solo', { providers: [{ providerId: 'claude' }] } as never), host('off', { ready: false }), host('old')],
      { '/remote/folder-repository': () => ({ status: 200, value: repo }), 'old /remote/folder-repository': () => ({ status: 200, value: { folder: true, url: 'https://t:secret@x/y' } }) });
    expect(await places.folderRepository('mac', 'codex', { path: '/work/parser' }, { sources: ['github.com/orchard/parser', 'github.com/me/parser'], branch: 'move/x' })).toEqual(repo);
    expect(calls.at(-1)).toBe('mac GET /remote/folder-repository?providerId=codex&path=%2Fwork%2Fparser&branch=move%2Fx&source=github.com%2Forchard%2Fparser&source=github.com%2Fme%2Fparser');
    // A Host without the chosen agent is still asked about its folder, through an agent it has.
    await places.folderRepository('solo', 'codex', { nativeSessionId: 's1' }, { sources: [] });
    expect(calls.at(-1)).toBe('solo GET /remote/folder-repository?providerId=claude&nativeSessionId=s1');
    expect(await places.folderRepository('off', 'claude', { path: '/w' }, { sources: [] })).toBeUndefined();
    expect(await places.folderRepository('old', 'claude', { path: '/w' }, { sources: [] })).toBeUndefined();
    expect(await places.folderRepository('nope', 'claude', { path: '/w' }, { sources: [] })).toBeUndefined();
  });
  it('creates a new folder under the first workspace, or under the one named, and returns the Controller\'s refusal as it is', async () => {
    const created: unknown[] = [];
    const { places } = stack([host('mac'), host('off', { ready: false })], { ...workspaces,
      '/remote/workspace-folders/create': ({ body }) => { created.push(body); return body.name === 'taken' ? { status: 409, value: { message: 'A file or folder with this name already exists. Choose another name.' } } : { status: 201, value: { path: `${body.parentPath}/${body.name}` } }; } });
    expect(await places.createFolder('mac', 'claude', 'shop-api')).toBe('/work/shop-api');
    expect(await places.createFolder('mac', 'claude', 'shop-api', '/code')).toBe('/code/shop-api');
    expect(created).toEqual([{ providerId: 'claude', parentPath: '/work', name: 'shop-api' }, { providerId: 'claude', parentPath: '/code', name: 'shop-api' }]);
    await expect(places.createFolder('mac', 'claude', 'taken')).rejects.toThrow('already exists');
    await expect(places.createFolder('off', 'claude', 'x')).rejects.toThrow('offline');
  });
});
