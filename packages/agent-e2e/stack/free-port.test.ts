import { createServer, type Server } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { probePort, startOnFreePort } from './free-port.js';

const servers: Server[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve())))); });
const listen = (port: number) => new Promise<Server>((resolve, reject) => {
  const server = createServer(); server.once('error', reject); server.listen(port, '127.0.0.1', () => { servers.push(server); resolve(server); });
});

// The race of 2026-12-10 (E15f, one run in six): the probe released its port and another worker bound it before the Relay did.
it('starts on another port when the probed one is taken before the real bind', async () => {
  const first = await probePort();
  await listen(first);
  const probed: number[] = [];
  const probe = async () => { const port = probed.length ? await probePort() : first; probed.push(port); return port; };
  const { port, started } = await startOnFreePort(listen, probe);
  expect(probed[0]).toBe(first);
  expect(port).not.toBe(first);
  expect((started.address() as { port: number }).port).toBe(port);
});

it('gives up after its attempts, and passes on a failure other than a taken port', async () => {
  const held = await listen(0), port = (held.address() as { port: number }).port;
  await expect(startOnFreePort(listen, async () => port, 3)).rejects.toMatchObject({ code: 'EADDRINUSE' });
  await expect(startOnFreePort(async () => { throw new Error('journal index unavailable'); })).rejects.toThrow('journal index unavailable');
});
