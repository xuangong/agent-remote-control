import { notifyFeedReopened } from '@orchardworks/agent-client';
import { act, useState } from 'react';
import { expect, it, vi } from 'vitest';
import { render } from '../../test/setup.js';
import { ControllerUpdates, controllerUpdateCoverage } from './ControllerUpdates.js';
import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';
import type { ControllerUpdateStatus } from '@orchardworks/agent-remote-protocol';
const release = { protocolVersion: '1.8.0', version: '0.2.0', revision: 'a'.repeat(40), sha256: 'b'.repeat(64), asset: 'orchardworks-agent-remote-controller-0.2.0.tgz', nodeMajor: 22, platforms: ['darwin-arm64'] };
const host: RemoteHost = { id: 'mac', name: 'Mac', online: true, access: 'owner', controller: { version: '0.1.0', revision: 'c'.repeat(40), platform: 'darwin', arch: 'arm64', nodeMajor: 22, remoteUpdate: true } };
const others: RemoteHost[] = [{ ...host, id: 'offline', online: false }, { ...host, id: 'shared', access: 'shared' }, { ...host, id: 'unsupported', controller: { ...host.controller!, platform: 'linux' } }];
function button(container: HTMLElement, label: string) { const element = [...container.querySelectorAll('button')].find(b => b.textContent === label); expect(element).toBeDefined(); return element!; }
it('refreshes on demand, prevents duplicate requests, and retains the last version on failure', async () => {
  let finish!: (value: { release: typeof release }) => void;
  const discover = vi.fn().mockResolvedValueOnce({ release }).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockRejectedValueOnce(new Error('Discovery unavailable')).mockResolvedValueOnce({ release });
  const service: HostPairingService = { hosts: async () => ({ hosts: [host] }), pair: async () => { throw new Error('unused'); }, controllerRelease: discover };
  const container = await render(<ControllerUpdates service={service} hosts={[host]} />);
  await act(async () => container.querySelector('button')!.click());
  await act(async () => button(container, 'Refresh').click());
  expect(discover).toHaveBeenLastCalledWith({ refresh: true });
  expect(button(container, 'Refreshing…').disabled).toBe(true);
  await act(async () => button(container, 'Refreshing…').click());
  expect(discover).toHaveBeenCalledTimes(2);
  await act(async () => finish({ release: { ...release, version: '0.3.0' } }));
  expect(container.textContent).toContain('Latest version: 0.3.0');
  await act(async () => button(container, 'Refresh').click());
  expect(container.textContent).toContain('Discovery unavailable');
  expect(container.textContent).toContain('Latest version: 0.3.0');
  expect(button(container, 'Refresh').disabled).toBe(false);
  await act(async () => button(container, 'Refresh').click());
  expect(container.textContent).not.toContain('Discovery unavailable');
});
it('allows a compatible Host independently of offline, shared and unsupported Hosts', () => {
  const coverage = controllerUpdateCoverage(release, [host, ...others]);
  expect(coverage.covered).toBe(false); expect(coverage.eligible.map(h => h.id)).toEqual(['mac']);
  expect(controllerUpdateCoverage({ ...release, protocolVersion: '99.0.0' }, [host]).eligible).toEqual([]);
});
it('requires confirmation for one Host and retains the operation ID on explicit retry', async () => {
  const requests: unknown[] = [];
  const service: HostPairingService = { hosts: async () => ({ hosts: [host] }), pair: async () => { throw new Error('unused'); }, controllerRelease: async () => ({ release }),
    controllerUpdate: vi.fn(async (_id, input) => { if (!input) return { phase: 'idle' as const, updatedAt: 0 };
      requests.push(input); throw new Error('Host connection lost'); }) };
  const container = await render(<ControllerUpdates service={service} hosts={[host, ...others]} />);
  await act(async () => container.querySelector('button')!.click());
  await act(async () => button(container, 'Update Host').click());
  expect(container.textContent).toContain('restarts as soon as the download is verified');
  expect(container.textContent).toContain('may be interrupted');
  expect(requests).toEqual([]);
  await act(async () => button(container, 'Confirm update').click());
  expect(requests).toHaveLength(1); expect(container.textContent).toContain('Host connection lost');
  await act(async () => button(container, 'Retry update').click());
  await act(async () => button(container, 'Confirm update').click());
  expect(requests).toHaveLength(2); expect(requests[1]).toEqual(requests[0]);
  expect(container.textContent).not.toContain('shared');
});
it('creates a fresh operation when discovery advances to another release', async () => {
  let latest = release;
  const requests: Array<{ version: string; operationId: string }> = [];
  const service: HostPairingService = { hosts: async () => ({ hosts: [host] }), pair: async () => { throw new Error('unused'); }, controllerRelease: async () => ({ release: latest }),
    controllerUpdate: async (_id, input) => { if (!input) return { phase: 'idle', updatedAt: 0 }; requests.push(input); return { ...input, phase: 'failed', updatedAt: Date.now() }; } };
  const container = await render(<ControllerUpdates service={service} hosts={[host]} />);
  await act(async () => container.querySelector('button')!.click());
  await act(async () => button(container, 'Update Host').click());
  await act(async () => button(container, 'Confirm update').click());
  latest = { ...release, version: '0.3.0' };
  await act(async () => notifyFeedReopened());
  await act(async () => button(container, 'Update Host').click());
  await act(async () => button(container, 'Confirm update').click());
  expect(requests.map(r => r.version)).toEqual(['0.2.0', '0.3.0']);
  expect(requests[1]!.operationId).not.toBe(requests[0]!.operationId);
});

it.each(['win32-x64', 'linux-x64', 'linux-arm64'])('discovers %s updates and confirms only managed installations', async platform => {
  const [os, arch] = platform.split('-');
  const managed: RemoteHost = { ...host, id: platform, name: platform, controller: { ...host.controller!, platform: os!, arch: arch! } };
  const legacy: RemoteHost = { ...managed, id: 'legacy', name: 'Legacy Host', controller: undefined };
  const latest = { ...release, platforms: ['darwin-arm64', platform] };
  let status: ControllerUpdateStatus = { phase: 'idle', updatedAt: 0 };
  expect(controllerUpdateCoverage(latest, [managed, legacy]).eligible).toEqual([managed]);
  const service: HostPairingService = { hosts: async () => ({ hosts: [managed, legacy] }), pair: async () => { throw new Error('unused'); },
    controllerRelease: async () => ({ release: latest }),
    controllerUpdate: vi.fn(async (_id, input) => input ? status = { ...input, phase: 'waiting', updatedAt: 1 } : status) };
  const container = await render(<ControllerUpdates service={service} hosts={[managed, legacy]} />);
  expect(container.textContent).toContain('0.2.0 available');
  await act(async () => container.querySelector('button')!.click());
  expect(container.textContent).toContain('Install the release launcher once');
  await act(async () => button(container, 'Update Host').click());
  expect(vi.mocked(service.controllerUpdate!).mock.calls.filter(([, input]) => input)).toEqual([]);
  await act(async () => button(container, 'Confirm update').click());
  expect(service.controllerUpdate).toHaveBeenCalledWith(platform, { version: '0.2.0', operationId: expect.any(String) });
  expect(container.textContent).toContain('Waiting for a safe restart');
});

it('offers a bridge first and a separately confirmed final update after reconnection', async () => {
  const latest = { ...release, version: '0.2.33', asset: 'orchardworks-agent-remote-controller-0.2.33.tgz' };
  const bridgeRelease = { ...release, version: '0.2.32', protocolVersion: '1.5.0', revision: 'd'.repeat(40), asset: 'orchardworks-agent-remote-controller-0.2.32.tgz' };
  const managed = { ...host, controller: { ...host.controller!, version: '0.2.30' } };
  const requests: Array<{ version: string; operationId: string }> = [];
  const service: HostPairingService = { hosts: async () => ({ hosts: [managed] }), pair: async () => { throw new Error('unused'); },
    controllerRelease: async () => ({ release: latest, bridgeRelease }),
    controllerUpdate: async (_id, input) => { if (!input) return { phase: 'idle', updatedAt: 0 }; requests.push(input); return { ...input, phase: 'succeeded', updatedAt: 1 }; } };
  function Hosts() {
    const [running, setRunning] = useState(managed);
    return <><ControllerUpdates service={service} hosts={[running]} /><button onClick={() => setRunning({ ...managed, controller: { ...managed.controller, version: bridgeRelease.version, revision: bridgeRelease.revision } })}>Reconnect bridge</button></>;
  }
  const container = await render(<Hosts />);
  await act(async () => container.querySelector('button')!.click());
  expect(container.textContent).toContain('Upgrade component: 0.2.32');
  await act(async () => button(container, 'Update Host').click());
  expect(container.textContent).toContain('continue to 0.2.33');
  await act(async () => button(container, 'Confirm update').click());
  expect(requests[0]?.version).toBe('0.2.32');
  await act(async () => button(container, 'Reconnect bridge').click());
  expect(container.textContent).toContain('Continue update to 0.2.33');
  await act(async () => button(container, 'Update Host').click());
  await act(async () => button(container, 'Confirm update').click());
  expect(requests.map(r => r.version)).toEqual(['0.2.32', '0.2.33']);
  expect(requests[1]!.operationId).not.toBe(requests[0]!.operationId);
});
it('keeps newer Hosts actionable when the legacy bridge is unavailable', () => {
  const latest = { ...release, version: '0.2.40' };
  const legacy = { ...host, id: 'old', controller: { ...host.controller!, version: '0.2.30' } };
  const modern = { ...host, controller: { ...host.controller!, version: '0.2.39' } };
  expect(controllerUpdateCoverage(latest, [legacy, modern]).eligible).toEqual([modern]);
});

it('updates to a standalone bridge and stops after the Host reconnects', async () => {
  const latest = { ...release, version: '0.2.32', protocolVersion: '1.5.0', asset: 'orchardworks-agent-remote-controller-0.2.32.tgz' };
  const managed = { ...host, controller: { ...host.controller!, version: '0.2.30' } };
  expect(controllerUpdateCoverage(latest, [managed]).covered).toBe(true);
  const requests: Array<{ version: string; operationId: string }> = [];
  const service: HostPairingService = { hosts: async () => ({ hosts: [managed] }), pair: async () => { throw new Error('unused'); },
    controllerRelease: async () => ({ release: latest }),
    controllerUpdate: async (_id, input) => { if (!input) return { phase: 'idle', updatedAt: 0 }; requests.push(input); return { ...input, phase: 'succeeded', updatedAt: 1 }; } };
  function Hosts() {
    const [running, setRunning] = useState(managed);
    return <><ControllerUpdates service={service} hosts={[running]} /><button onClick={() => setRunning({ ...managed, controller: { ...managed.controller, version: latest.version, revision: latest.revision } })}>Reconnect</button></>;
  }
  const container = await render(<Hosts />);
  await act(async () => container.querySelector('button')!.click());
  await act(async () => button(container, 'Update Host').click());
  await act(async () => button(container, 'Confirm update').click());
  expect(requests.map(r => r.version)).toEqual(['0.2.32']);
  await act(async () => button(container, 'Reconnect').click());
  expect(container.textContent).toContain('Updated');
  expect(container.textContent).not.toContain('Update Host');
  expect(container.textContent).not.toContain('0.2.33');
  expect(container.textContent).not.toContain('not compatible');
});

it('confirms the correct upgrade component for each legacy version in a mixed fleet', async () => {
  const latest = { ...release, version: '0.2.40', asset: 'orchardworks-agent-remote-controller-0.2.40.tgz' };
  const bridges = [
    { ...release, version: '0.2.32', protocolVersion: '1.5.0', asset: 'orchardworks-agent-remote-controller-0.2.32.tgz' },
    { ...release, version: '0.2.33', protocolVersion: '1.6.0', asset: 'orchardworks-agent-remote-controller-0.2.33.tgz' },
  ];
  const managed = ['0.2.30', '0.2.31', '0.2.39'].map(version => ({ ...host, id: version, name: version, controller: { ...host.controller!, version } }));
  const requests: Array<[string, string]> = [];
  const service: HostPairingService = { hosts: async () => ({ hosts: managed }), pair: async () => { throw new Error('unused'); },
    controllerRelease: async () => ({ release: latest, bridgeRelease: bridges[0], bridgeReleases: bridges }),
    controllerUpdate: async (id, input) => { if (!input) return { phase: 'idle', updatedAt: 0 }; requests.push([id, input.version]); return { ...input, phase: 'downloading', updatedAt: 1 }; } };
  const container = await render(<ControllerUpdates service={service} hosts={managed} />);
  await act(async () => container.querySelector('button')!.click());
  expect(container.textContent).toContain('Upgrade component: 0.2.32');
  expect(container.textContent).toContain('Upgrade component: 0.2.33');
  await act(async () => button(container, 'Update 3 Hosts').click());
  await act(async () => button(container, 'Confirm update').click());
  expect(requests).toEqual([['0.2.30', '0.2.32'], ['0.2.31', '0.2.33'], ['0.2.39', '0.2.40']]);
});
it('surfaces Controller health problems in the collapsed heading and lists them per Host', async () => {
  const health = { warnings: [
    { code: 'repeated_attach_failure', severity: 'warning', message: 'Browsers asked to reopen a session owned by a native CLI 80 times in the last hour.' },
    { code: 'unverified_native_version', severity: 'notice', message: 'codex 0.163.0 is newer than 0.162.0.' },
  ], natives: [{ providerId: 'codex', version: '0.163.0', verified: '0.162.0', newer: true }], launcher: { managed: true } };
  const service: HostPairingService = { hosts: async () => ({ hosts: [host] }), pair: async () => { throw new Error('unused'); }, controllerRelease: async () => ({ release }),
    controllerUpdate: async () => ({ phase: 'idle' as const, updatedAt: 0, health }) as never };
  const container = await render(<ControllerUpdates service={service} hosts={[host]} />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(container.querySelector('button')!.textContent).toContain('1 problem');
  await act(async () => container.querySelector('button')!.click());
  const details = container.querySelector('[aria-label="Controller health"]')!;
  expect(details.textContent).toContain('native CLI 80 times');
  expect(details.textContent).toContain('codex 0.163.0 is newer');
  expect(details.textContent).toContain('codex 0.163.0 · launcher before 0.2.57');
  expect(details.querySelectorAll('[role="alert"]')).toHaveLength(1);
});
it('offers to continue only when the Host can install the latest release', async () => {
  const windows = { ...host, id: 'windows', name: 'Windows', controller: { ...host.controller!, version: '0.1.5', platform: 'win32', arch: 'x64' } };
  const finished: ControllerUpdateStatus = { phase: 'succeeded', version: '0.1.5', operationId: 'previous', updatedAt: 1 };
  const service: HostPairingService = { hosts: async () => ({ hosts: [windows] }), pair: async () => { throw new Error('unused'); },
    controllerRelease: async () => ({ release }), controllerUpdate: async () => finished };
  const container = await render(<ControllerUpdates service={service} hosts={[windows]} />);
  await act(async () => container.querySelector('button')!.click());
  await vi.waitFor(() => expect(container.textContent).toContain('0.2.0 does not support this Host'));
  expect(container.textContent).not.toContain('Continue update');
  expect([...container.querySelectorAll('button')].some(item => item.textContent === 'Update Host')).toBe(false);
});
it('shows a failed update with its step and cause, and turns retry on only when the Controller back-off ends', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  try {
    const retryAfter = Date.now() + 60_000;
    const failed: ControllerUpdateStatus = { phase: 'failed', version: '0.2.0', operationId: 'operation-one', updatedAt: Date.now(), failures: 1, retryAfter,
      message: 'Controller update failed at install: timed out after 240 s\nnpm error network request to https://mirrors.example/npm/zod failed' };
    const service: HostPairingService = { hosts: async () => ({ hosts: [host] }), pair: async () => { throw new Error('unused'); }, controllerRelease: async () => ({ release }),
      controllerUpdate: async () => failed };
    const container = await render(<ControllerUpdates service={service} hosts={[host]} />);
    await act(async () => container.querySelector('button')!.click());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(container.textContent).toContain('Update failed Controller update failed at install: timed out after 240 s');
    expect(container.textContent).toContain('npm error network request to https://mirrors.example/npm/zod failed');
    expect(container.textContent).toContain('Retry is available after');
    expect(button(container, 'Retry update').disabled).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_100); });
    expect(container.textContent).not.toContain('Retry is available after');
    expect(button(container, 'Retry update').disabled).toBe(false);
  } finally { vi.useRealTimers(); }
});
