import { act } from 'react';
import { beforeAll, afterEach, expect, it, vi } from 'vitest';
import type { HostProvider } from './kernel/remote-host.js';
import { App, type LabTransport } from './App.js';
import { PROTOCOL_VERSION } from '@orchardworks/agent-remote-protocol';
import { SessionDirectoryClient } from './kernel/directory-client.js';
import { replicaState } from './test/fixtures.js';
import { render } from './test/setup.js';
import { loadScreens } from './app/lazy-screens.js';
import { nextPopstate, waitFor } from './test/wait.js';

// Settings, the Trace and the Inspector are chunks the page warms when idle; a test opens them as a settled page would.
beforeAll(() => loadScreens());

afterEach(() => { vi.unstubAllGlobals(); window.localStorage.clear(); });

async function setup(localProviders: 'ready' | 'empty' | 'error' = 'ready', discovered = false, liveSessions = false) {
  let online = true;
  let deskProviders: HostProvider[] = [{ providerId: 'dsh', displayName: 'DeepSeek Harness' }, { providerId: 'codex', displayName: 'Codex CLI' }];
  const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
  const tunnelRequests: string[] = [];
  vi.stubGlobal('fetch', async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/session-successions')) return Response.json({ code: 'route_not_found', error: 'Unsupported' }, { status: 404 });
    if (url.pathname.includes('/vscode-tunnel')) {
      tunnelRequests.push(url.pathname);
      return Response.json({ status: 'stopped', processAlive: false, revision: 0 });
    }
    if (url.pathname === '/v1/providers') return Response.json(localProviders === 'error'
      ? { error: 'Local providers unavailable' }
      : { protocolVersion: '1.8.0', type: 'provider_list', payload: { providers: localProviders === 'empty' ? [] : [{ providerId: 'recorded', displayName: 'Recorded semantic Provider' }] } }, { status: localProviders === 'error' ? 503 : 200 });
    if (url.pathname.endsWith('/hosts')) return Response.json({ hosts: [
      { id: 'desk', name: 'Desk Host', online, providerId: 'dsh', providers: deskProviders },
      { id: 'studio', name: 'Studio Host', online: true, providers: [
        { providerId: 'codex', displayName: 'Codex CLI' },
        { providerId: 'example', displayName: 'Example Agent' },
      ] },
      { id: 'laptop', name: 'Laptop DSH', providerId: 'dsh', online: true },
    ] });
    if (url.pathname.endsWith('/workspaces')) return Response.json({ workspaces: [{ id: url.pathname.includes('/desk/') ? 'desk-workspace' : 'other-workspace', name: 'Project', path: '/project' }] });
    if (url.pathname.endsWith('/catalog')) return Response.json({ items: discovered ? [{ providerId: 'codex', nativeSessionId: liveSessions ? url.pathname.includes('/studio/') ? 'native-studio' : 'native-desk' : 'native-codex', title: 'Existing Codex', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', state: 'idle' }] : [], hasMore: false, revision: '1' });
    if (url.pathname.endsWith('/attach')) {
      const nativeSessionId = liveSessions ? JSON.parse(String(init?.body)).nativeSessionId as string : 'native-codex';
      return Response.json({ agentId: liveSessions ? nativeSessionId.replace('native-', '') : 'remote-codex-agent', nativeSessionId });
    }
    if (url.pathname.endsWith('/create')) {
      requests.push({ path: url.pathname, body: JSON.parse(String(init?.body)) });
      return Response.json({ code: 'invalid_request', error: 'Choose a workspace' }, { status: 400 });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  const snapshot = (agentId: string) => ({ ...replicaState.agent!, id: agentId, providerId: 'codex',
    persistence: { providerId: 'codex', sessionId: `native-${agentId}`, opaque: `native-${agentId}` },
    runtimeInfo: { providerId: 'codex', sessionId: `native-${agentId}`, status: 'idle' as const } });
  const transport: LabTransport | undefined = liveSessions ? {
    listProviders: async () => [], createAgent: async () => { throw new Error('Not used'); }, resumeAgent: async () => { throw new Error('Not used'); },
    fetchSnapshot: async agentId => ({ protocolVersion: PROTOCOL_VERSION, type: 'agent_snapshot', payload: snapshot(agentId) }),
    fetchTimeline: async agentId => ({ protocolVersion: PROTOCOL_VERSION, type: 'timeline_page', payload: {
      requestId: 'page', agentId, epoch: 'epoch', direction: 'tail', reset: false, staleCursor: false, gap: false,
      window: { minSeq: 1, maxSeq: 0, nextSeq: 1 }, startCursor: null, endCursor: null, entries: [], hasOlder: false, hasNewer: false, error: null,
    } }),
    onDiagnostic: () => () => {}, onProtocolMessage: () => () => {},
    connect: (agentId, listener) => {
      queueMicrotask(() => {
        listener.onOpen();
        listener.onMessage({ protocolVersion: PROTOCOL_VERSION, type: 'negotiated', sessionControl: true });
        listener.onMessage({ protocolVersion: PROTOCOL_VERSION, type: 'session_control', payload: { agentId, revision: 'control', access: 'control', available: false, token: 'token' } });
        listener.onMessage({ protocolVersion: PROTOCOL_VERSION, type: 'agent_snapshot', payload: snapshot(agentId) });
      });
      return { close() {}, send(message) {
        if (message.type === 'session_control_request') queueMicrotask(() => listener.onMessage({ protocolVersion: PROTOCOL_VERSION, type: 'session_control', payload: { agentId, requestId: message.payload.requestId, revision: 'control', access: 'control', available: false, token: 'token' } }));
        if (message.type === 'timeline_subscription') queueMicrotask(() => listener.onMessage({ protocolVersion: PROTOCOL_VERSION, type: 'timeline_subscribed', payload: { requestId: message.payload.requestId, agentIds: [agentId] } }));
      } };
    },
  } : undefined;
  const container = await render(<App baseUrl="http://localhost/" transport={transport} directory={liveSessions ? new SessionDirectoryClient('http://localhost/') : undefined} />);
  const provider = () => container.querySelector<HTMLSelectElement>('#provider-select')!;
  const create = () => container.querySelector<HTMLButtonElement>('[data-testid="session-create"]')!;
  const browse = () => container.querySelector<HTMLSelectElement>('[aria-label="Browse provider"]')!;
  const selectProvider = async (id: string) => act(async () => {
    browse().value = JSON.stringify([container.querySelector<HTMLSelectElement>('#remote-host')!.value, id]);
    browse().dispatchEvent(new Event('change', { bubbles: true }));
  });
  const selectHost = async (id: string) => act(async () => {
    const hosts = container.querySelector<HTMLSelectElement>('#remote-host')!;
    hosts.value = id;
    hosts.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const refresh = async () => act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === 'Retry Hosts')!.click());
  return { container, provider, browse, create, selectHost, selectProvider, refresh, requests, tunnelRequests, disconnect: () => { online = false; }, setProviders: (providers: HostProvider[]) => { deskProviders = providers; } };
}

it('routes Provider creation to each selected DSH Host and clears settings when switching back to local', async () => {
  const f = await setup();
  await f.selectHost('desk');
  expect(f.container.querySelector<HTMLSelectElement>('#remote-host')?.value).toBe('desk');
  expect(f.container.querySelector('#session-mode')).toBeNull();
  const workspace = [...f.container.querySelectorAll('label')].find(label => label.textContent === 'Workspace')!.control as HTMLSelectElement;
  await act(async () => { workspace.value = 'desk-workspace'; workspace.dispatchEvent(new Event('change', { bubbles: true })); });
  await act(async () => f.create().click());
  expect(f.requests[0]).toEqual({ path: '/v1/remote/hosts/desk/create', body: { providerId: 'dsh', operationId: expect.any(String), workspaceId: 'desk-workspace' } });
  await f.selectHost('laptop');
  await act(async () => f.create().click());
  expect(f.requests[1]).toEqual({ path: '/v1/remote/hosts/laptop/create', body: { providerId: 'dsh', operationId: expect.any(String) } });
  await f.selectHost('local');
  await act(async () => f.create().click());
  expect(f.requests[2]).toEqual({ path: '/v1/remote/create', body: { providerId: 'recorded', operationId: expect.any(String) } });
});

it('renders every Provider on a Host and preserves Codex creation options', async () => {
  const f = await setup();
  await f.selectHost('desk');
  await f.selectProvider('codex');
  const set = async (selector: string, value: string) => act(async () => {
    const input = f.container.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!;
    const prototype = input instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLSelectElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await set('#session-directory', '/tmp/codex-project');
  await set('#session-model', 'gpt-5.1-codex');
  await set('#session-effort', 'high');
  await act(async () => f.create().click());
  expect(f.requests[0]).toEqual({ path: '/v1/remote/hosts/desk/create', body: {
    providerId: 'codex', operationId: expect.any(String), cwd: '/tmp/codex-project', model: 'gpt-5.1-codex', reasoningEffort: 'high',
  } });
});

it('uses an advertised Provider when selecting a multi-provider Host directly', async () => {
  const f = await setup();
  await f.selectHost('desk');
  await f.selectProvider('codex');
  const connectedHost = f.container.querySelector<HTMLSelectElement>('#remote-host')!;
  await act(async () => { connectedHost.value = 'studio'; connectedHost.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(f.provider().selectedOptions[0]?.textContent).toBe('Codex CLI');
  await act(async () => f.create().click());
  expect(f.requests[0]).toEqual({ path: '/v1/remote/hosts/studio/create', body: { providerId: 'codex', operationId: expect.any(String) } });

  await act(async () => { connectedHost.value = 'desk'; connectedHost.dispatchEvent(new Event('change', { bubbles: true })); });
  await act(async () => { connectedHost.value = 'studio'; connectedHost.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(f.provider().selectedOptions[0]?.textContent).toBe('Codex CLI');
  expect(f.provider().value).not.toContain('dsh');
});

it('uses the remote Host descriptor when opening an existing session', async () => {
  const f = await setup('ready', true);
  await f.selectHost('desk');
  await f.selectProvider('codex');
  await act(async () => [...f.container.querySelectorAll<HTMLButtonElement>('.lab-session-row')].find((button) => button.textContent?.includes('Existing Codex'))!.click());
  expect(f.container.querySelector('[data-testid="connection-summary"]')?.textContent).toContain('Codex CLI · Desk Host');
  expect(f.container.querySelector('[data-testid="connection-summary"]')?.textContent).not.toContain('Online');
});

it("controls each Host's tunnel from its own page in Settings > Computers while another Host's session stays open", async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn() }));
  const f = await setup('ready', true);
  await f.selectHost('desk');
  await f.selectProvider('codex');
  await act(async () => [...f.container.querySelectorAll<HTMLButtonElement>('.lab-session-row')].find(button => button.textContent?.includes('Existing Codex'))!.click());
  const panel = () => f.container.querySelector<HTMLElement>('[aria-label="Host VS Code tunnel"]')!;
  expect(panel()).toBeNull();
  await act(async () => f.container.querySelector<HTMLButtonElement>('.lab-rail button[aria-label="Settings"]')!.click());
  await act(async () => [...f.container.querySelectorAll<HTMLButtonElement>('.lab-settings-group')].find(item => item.textContent === 'Computers')!.click());
  // A computer's page opens on Overview; its tunnel is on Connections.
  const openHost = async (id: string) => {
    await act(async () => f.container.querySelector<HTMLButtonElement>(`.lab-host-card[data-host-id="${id}"] .lab-host-open`)!.click());
    await act(async () => [...f.container.querySelectorAll<HTMLButtonElement>('.lab-host-tabs button')].find(tab => tab.textContent === 'Connections')!.click());
  };
  const back = async () => { await act(async () => f.container.querySelector<HTMLButtonElement>('.lab-host-back')!.click()); await waitFor(() => expect(f.container.querySelector('.lab-host-page')).toBeNull()); };
  await openHost('desk');
  expect(panel().textContent).toContain('Desk Host');
  await act(async () => panel().querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await back();
  await openHost('studio');
  expect(panel().textContent).toContain('Studio Host');
  expect(panel().textContent).not.toContain('Desk Host');
  // The conversation open on Desk Host is untouched by looking at another Host's page.
  expect(f.container.querySelector('[data-testid="connection-summary"]')?.textContent).toContain('Codex CLI · Desk Host');
  expect(panel().querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false);
  f.tunnelRequests.length = 0;
  await act(async () => [...panel().querySelectorAll('button')].find(button => button.textContent === 'Refresh')!.click());
  expect(f.tunnelRequests).toEqual(['/v1/remote/hosts/studio/vscode-tunnel']);
  await act(async () => panel().querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await act(async () => [...panel().querySelectorAll('button')].find(button => button.textContent === 'Start tunnel')!.click());
  expect(f.tunnelRequests.at(-1)).toBe('/v1/remote/hosts/studio/vscode-tunnel/start');
});

it.each(['empty', 'error'] as const)('keeps remote Providers usable when the local catalog is %s', async (status) => {
  const f = await setup(status);
  await f.selectHost('desk');
  expect(f.create().disabled).toBe(false);
  expect(f.container.textContent).not.toContain('No Provider is registered');
  await act(async () => f.create().click());
  expect(f.requests[0]?.path).toBe('/v1/remote/hosts/desk/create');
});

it('shows an offline Host without trapping the Provider selector or showing a false opening state', async () => {
  const f = await setup();
  await f.selectHost('desk');
  f.disconnect();
  await act(async () => [...f.container.querySelectorAll('button')].find((button) => button.textContent === 'Retry Hosts')!.click());
  expect(f.create().disabled).toBe(true);
  expect(f.create().textContent).not.toContain('Opening');
  expect(f.provider().disabled).toBe(false);
  expect(f.provider().selectedOptions[0]?.textContent).toBe('DeepSeek Harness');
  expect(f.container.querySelector<HTMLSelectElement>('#remote-host')?.selectedOptions[0]?.textContent).toContain('Offline');
  await f.selectHost('laptop');
  expect(f.create().disabled).toBe(false);
});

it.each([false, true])('scopes browse and creation choices to the selected Host (compact: %s)', async (compact) => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: compact && query === '(max-width: 1180px)', media: query, onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn() }));
  const f = await setup();
  await f.selectHost('desk');
  const names = (select: HTMLSelectElement) => [...select.options].map(option => option.textContent);
  expect(names(f.browse())).toEqual(['DeepSeek Harness', 'Codex CLI']);
  expect(names(f.provider())).toEqual(names(f.browse()));
  await f.selectHost('studio');
  expect(names(f.browse())).toEqual(['Codex CLI', 'Example Agent']);
  expect(f.browse().value).toBe('["studio","codex"]');
  await f.selectProvider('example');
  await f.selectHost('desk');
  expect(f.browse().value).toBe('["desk","dsh"]');
  await f.selectProvider('codex');
  await f.selectHost('studio');
  await f.selectHost('desk');
  expect(f.browse().value).toBe('["desk","codex"]');
});

it('reconciles discovered Providers without switching Hosts or retaining a disabled Provider', async () => {
  const f = await setup();
  await f.selectHost('desk');
  await f.selectProvider('codex');
  f.setProviders([{ providerId: 'dsh', displayName: 'DeepSeek Harness' }]);
  await f.refresh();
  expect(f.browse().value).toBe('["desk","dsh"]');
  f.setProviders([]);
  await f.refresh();
  expect(f.browse().disabled).toBe(true);
  expect(f.browse().textContent).toContain('No providers available');
  expect(f.provider().value).toBe('');
  expect(f.create().disabled).toBe(true);
  expect(f.container.querySelector<HTMLSelectElement>('#remote-host')?.value).toBe('desk');
  f.setProviders([{ providerId: 'codex', displayName: 'Codex CLI' }]);
  await f.refresh();
  expect(f.browse().value).toBe('["desk","codex"]');
  expect(f.create().disabled).toBe(false);
});

it('lets conversation history leave an offline Host for a visited session on another Host', async () => {
  const f = await setup('ready', true, true);
  // Opening a session is asynchronous (attach, snapshot, timeline); the test waits for the address the page writes, not for a time.
  const addressed = (host: string) => waitFor(async () => {
    await act(async () => {});
    expect(new URLSearchParams(location.search).get('host')).toBe(host);
  });
  const openExisting = async (host: string) => {
    await f.selectHost(host);
    await f.selectProvider('codex');
    await act(async () => [...f.container.querySelectorAll<HTMLButtonElement>('.lab-session-row')].find(button => button.textContent?.includes('Existing Codex'))!.click());
    await addressed(host);
  };
  await openExisting('studio');
  await openExisting('desk');
  expect(new URLSearchParams(location.search).get('host')).toBe('desk');
  f.disconnect();
  await f.refresh();
  expect(f.container.querySelector('[data-testid="connection-summary"]')?.textContent).not.toContain('offline');
  const back = f.container.querySelector<HTMLButtonElement>('[aria-label="Back to previous conversation"]')!;
  expect(back.disabled).toBe(false);
  await act(async () => { const popped = nextPopstate(); back.click(); await popped; });
  await addressed('studio');
  expect(f.container.querySelector('[data-testid="connection-summary"]')?.textContent).toContain('Studio Host');
});

it('keeps the session list after Host details in the wide sidebar, with Previews and the tunnel on the Host page', async () => {
  const f = await setup('ready', true);
  await f.selectHost('desk');
  const content = f.container.querySelector<HTMLElement>('.lab-sidebar-content')!;
  const hosts = content.querySelector<HTMLElement>('[aria-label="Remote Hosts"]')!;
  const details = hosts.querySelector<HTMLDetailsElement>('details.lab-host-disclosure')!;
  expect(details.open).toBe(false);
  expect(details.contains(hosts.querySelector('#host-environment-filter'))).toBe(true);
  expect(content.querySelector('[aria-label="Host VS Code tunnel"]')).toBeNull();
  const list = content.querySelector<HTMLElement>('.lab-directory-panel')!;
  expect(content.querySelector('[aria-label="Host previews"]')).toBeNull();
  expect(hosts.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
