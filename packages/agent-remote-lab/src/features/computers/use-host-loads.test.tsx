import { act, useState } from 'react';
import { expect, it, vi } from 'vitest';
import type { HostStatus } from '@orchardworks/agent-remote-protocol';
import { render } from '../../test/setup.js';
import { useHostLoads } from './use-host-loads.js';

const status = (used: number, usage: number) => ({ sampledAt: 1, sessions: { running: 0, waiting: 0, idle: 0, failed: 0 }, cpu: { cores: 8, usage }, memory: { total: 100, used } }) as HostStatus;
const hosts = [{ id: 'a', online: true, hostStatus: true as const }, { id: 'b', online: true, hostStatus: true as const }, { id: 'off', online: false, hostStatus: true as const }, { id: 'old', online: true }];
function Probe({ read, enabled = true }: { read: (id: string) => Promise<HostStatus>; enabled?: boolean }) {
  return <p>{JSON.stringify(useHostLoads(read, hosts, enabled))}</p>;
}
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

it('reads each online computer that reports status once, marks the figures it gets and leaves the one that failed unmarked', async () => {
  const read = vi.fn(async (id: string) => { if (id === 'b') throw new Error('down'); return status(80, 0.2); });
  const container = await render(<Probe read={read} />); await settle();
  expect(read.mock.calls.map(call => call[0])).toEqual(['a', 'b']);
  expect(JSON.parse(container.textContent!)).toEqual({ a: 'busy' });
});

it('reads nothing while no select is open', async () => {
  const read = vi.fn(async () => status(10, 0.1));
  await render(<Probe read={read} enabled={false} />); await settle();
  expect(read).not.toHaveBeenCalled();
});

it('reads nothing again when a render only brings a new reader function', async () => {
  const read = vi.fn(async (_id: string) => status(10, 0.1));
  let renderAgain = () => {};
  function Parent() {
    const [count, setCount] = useState(0);
    renderAgain = () => setCount(count + 1);
    return <Probe read={(id: string) => read(id)} />;
  }
  await render(<Parent />); await settle();
  for (let index = 0; index < 3; index++) { await act(async () => renderAgain()); await settle(); }
  expect(read.mock.calls.map(call => call[0])).toEqual(['a', 'b']);
});
