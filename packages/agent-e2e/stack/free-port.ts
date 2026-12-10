/**
 * A port for a server whose address must be known before it starts (the Relay's origin is part of its options). A probe finds a free port
 * and releases it, so another process can take it before the real bind: the real bind decides. A start that finds the port taken
 * (EADDRINUSE) gives back what it built and starts again on another port; any other failure is the caller's.
 */
import { createServer } from 'node:net';

/** A port free at the moment of asking; nothing holds it afterwards. */
export async function probePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address() as { port: number }; probe.close(() => resolvePort(port)); });
  });
}

const taken = (error: unknown) => !!error && typeof error === 'object' && 'code' in error && error.code === 'EADDRINUSE';

/**
 * Starts something on a free port: `start` builds and binds it for the port; when the bind finds the port taken, `start` must have released
 * what it built, and the next port is tried. At most `attempts` ports.
 */
export async function startOnFreePort<T>(start: (port: number) => Promise<T>, probe: () => Promise<number> = probePort, attempts = 5): Promise<{ port: number; started: T }> {
  for (let attempt = 1; ; attempt++) {
    const port = await probe();
    try { return { port, started: await start(port) }; }
    catch (error) { if (!taken(error) || attempt >= attempts) throw error; }
  }
}
