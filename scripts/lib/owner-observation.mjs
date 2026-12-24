// Fixed routes for the operator's private, independently supervised observation service.
import { randomUUID } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join } from 'node:path';

function requireObservation(ok) {
  if (!ok) throw Error('owner observation unavailable');
}

export function operatorDirectory(directory) {
  const parent = lstatSync(directory);
  requireObservation(realpathSync(directory) === directory && parent.isDirectory() &&
    parent.uid === process.getuid() && (parent.mode & 0o7777) === 0o700);
}

function exchange(socketPath, path, timeout, body) {
  operatorDirectory(dirname(socketPath));
  const endpoint = lstatSync(socketPath);
  requireObservation(Buffer.byteLength(socketPath) < 104 && endpoint.isSocket() &&
    endpoint.uid === process.getuid() && (endpoint.mode & 0o7777) === 0o600);
  const nonce = randomUUID();
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path, agent: false, method: body ? 'POST' : 'GET', headers: {
      ...(body && { 'content-type': 'application/octet-stream', 'content-length': body.length }),
      'x-arc-nonce': nonce, 'cache-control': 'no-store',
    } }, response => {
      const chunks = [];
      let size = 0;
      response.on('error', reject);
      if (response.statusCode !== 200 || response.headers['x-arc-nonce'] !== nonce) {
        req.destroy(Error('unconfirmed observation'));
        return;
      }
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 65536) req.destroy(Error('oversized observation'));
        else chunks.push(chunk);
      });
      response.on('end', () => {
        if (response.complete && size > 0 && size <= 65536) resolve(Buffer.concat(chunks));
        else reject(Error('incomplete observation'));
      });
    });
    req.end(body);
    const timer = setTimeout(() => req.destroy(Error('observation timeout')), timeout);
    req.on('error', reject);
    req.on('upgrade', (_, socket) => {
      socket.destroy();
      reject(Error('unexpected upgrade'));
    });
    req.on('close', () => {
      clearTimeout(timer);
      reject(Error('closed observation'));
    });
  });
}

function connect(directory, timeout, writable) {
  requireObservation(Number.isInteger(timeout) && timeout > 0 && timeout <= 2000);
  const socket = join(directory, 'observer.sock');
  // Keep within the shorter Darwin sockaddr_un.sun_path, including its terminator.
  requireObservation(Buffer.byteLength(socket) < 104 && realpathSync(directory) === directory);
  const started = performance.now();
  let clock;
  async function observe(path, body) {
    const before = performance.now();
    const remaining = Math.floor(30000 - (before - started));
    requireObservation(remaining > 0);
    const bytes = await exchange(socket, path, Math.min(timeout, remaining), body);
    const after = performance.now();
    requireObservation(after - before < timeout && after - started < 30000);
    return { bytes, before, after };
  }
  const hash = id => requireObservation(typeof id === 'string' && /^[a-f0-9]{64}$/.test(id));
  const send = async (path, body) => {
    requireObservation(Buffer.isBuffer(body) && body.length > 0 && body.length <= 65536);
    return (await observe(path, body)).bytes;
  };
  return {
    ...(writable && {
      store: (id, bytes) => { hash(id); return send('/v1/archive/' + id, bytes); },
      claim: (id, bytes) => { hash(id); return send('/v1/intent/' + id, bytes); },
      sign: bytes => send('/v1/sign', bytes),
      dispatch: bytes => send('/v1/dispatch', bytes),
    }),
    async read(host) {
      hash(host);
      return JSON.parse((await observe('/v1/inventory/' + host)).bytes);
    },
    async snapshot() {
      const { bytes, before, after } = await observe('/v1/active');
      const { active, revoked, now } = JSON.parse(bytes);
      requireObservation(revoked === false && active?.exclusive === true && Number.isSafeInteger(now));
      if (clock) {
        requireObservation(now >= clock.at && now - clock.at + 2 >= before - clock.after);
      }
      clock = { at: now, before, after, expiresAt: Math.min(active.expiresAt, active.startedAt + 120000) };
      return active;
    },
    now() {
      const current = performance.now();
      // Charge the full round trip against expiry. Never advance report timestamps into eligibility.
      requireObservation(clock && current - started < 30000 &&
        clock.at + Math.ceil(current - clock.before) < clock.expiresAt);
      return clock.at;
    },
    async reports() {
      return JSON.parse((await observe('/v1/reports')).bytes);
    },
    async archived(id) {
      hash(id);
      return (await observe('/v1/archive/' + id)).bytes;
    },
  };
}

export const observationPorts = (directory, timeout = 2000) => connect(directory, timeout, false);
export const recoveryPorts = (directory, timeout = 2000) => connect(directory, timeout, true);
