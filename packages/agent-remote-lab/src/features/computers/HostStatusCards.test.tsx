import { describe, expect, it } from 'vitest';
import type { HostStatus } from '@orchardworks/agent-remote-protocol';
import { render } from '../../test/setup.js';
import type { RemoteHost } from '../../kernel/remote-host.js';
import { HostStatusCards } from './HostStatusCards.js';

const status: HostStatus = { sampledAt: 1_796_300_000_000, controllerStartedAt: 1, sessions: { running: 1, waiting: 0, idle: 2, failed: 0 }, cpu: { cores: 10, usage: 0.4 },
  memory: { total: 16e9, used: 8e9 }, disks: [{ kind: 'home', path: '/home/x', total: 500e9, used: 100e9 }], processes: [{ kind: 'session', label: 'claude', cpu: 0.5, memory: 5e8 }] };
const host: RemoteHost = { id: 'studio', name: 'Mac mini', online: true, access: 'owner', hostStatus: true, maintenance: true } as RemoteHost;
const text = async (candidate: RemoteHost) => (await render(<HostStatusCards host={candidate} report={{ status, recorded: false }} />)).textContent ?? '';

describe('the resource cards of a computer', () => {
  it('leave CPU, memory and the Controller\'s process list to the live panel when the Controller has it, so no figure is shown twice', async () => {
    const live = await text(host);
    expect(live).toContain('sessions');
    expect(live).toContain('Home');
    expect(live).not.toMatch(/CPU|Memory|What uses this machine/);
  });
  it('still show them for an older Controller and for an offline computer\'s last report', async () => {
    for (const older of [{ ...host, maintenance: undefined }, { ...host, online: false }]) expect(await text(older)).toMatch(/CPU[\s\S]*Memory[\s\S]*What uses this machine/);
  });
});
