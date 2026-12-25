// Private transport adapter. Authorization, immutable storage, monotonic leases and signing
// belong to the independent authority. It must check the lease atomically at every mutation.
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { chmod } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { operatorDirectory } from './owner-observation.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const encode = value => Buffer.from(JSON.stringify(value));
function check(ok) {
  if (!ok) throw Error('unavailable');
}

async function route(authority, method, path, bytes) {
  const snapshot = await authority.snapshot();
  const { active, revoked, now } = snapshot;
  check(revoked === false && active.exclusive === true && Number.isSafeInteger(now) &&
    Number.isSafeInteger(active.startedAt) && Number.isSafeInteger(active.expiresAt) &&
    active.startedAt <= now && now < active.expiresAt && now - active.startedAt < 120000);
  const [, kind, id] = /^\/v1\/(archive|inventory|intent)\/([a-f0-9]{64})$/.exec(path) ?? [];
  const get = method === 'GET';
  if (get && path === '/v1/active') return encode(snapshot);
  if (get && path === '/v1/reports') return encode(await authority.reports(active));
  if (get && kind === 'inventory') {
    check(id === (active.request.host ?? active.request.plan.hosts[0].host));
    return encode(await authority.read(active, id));
  }
  if (kind === 'archive') {
    if (!get) {
      check(hash(bytes) === id);
      await authority.retain(active, id, bytes);
    }
    const saved = await authority.archived(active, id);
    check(Buffer.isBuffer(saved) && hash(saved) === id);
    return saved;
  }
  check(!get && active.request.domain === 'arc-isolated-update-v1' && active.request.stage === 'recover');
  const { binding, connection, plan } = active.request;
  const row = plan.hosts[0];
  const slot = hash(encode(['arc-update-intent-v1', row.installation, row.generation]));
  const body = JSON.parse(bytes);
  check(connection && encode(body).equals(bytes));
  if (kind === 'intent') {
    check(id === slot && body.id === slot && body.pin === active.configDigest && body.operationId === binding[4]
      && /^[a-f0-9-]{36}$/.test(body.nonce) && /^[a-f0-9]{64}$/.test(body.evidence));
    await authority.claim(active, id, bytes);
    return authority.intent(active, id);
  }
  const intent = JSON.parse(await authority.intent(active, slot));
  check(intent.pin === active.configDigest && intent.id === slot && intent.operationId === binding[4]);
  if (path === '/v1/sign') {
    const at = body.at(-1);
    check(Number.isSafeInteger(at) && at >= active.startedAt && at <= now
      && encode([active.request.domain, ...binding, connection, intent.evidence, at]).equals(bytes));
    return authority.signOnce(active, intent, bytes);
  }
  check(path === '/v1/dispatch' && body.id === slot && body.pin === intent.pin && body.nonce === intent.nonce
    && body.approval.operationId === intent.operationId && body.approval.evidence === intent.evidence);
  return encode(await authority.dispatchOnce(active, intent, body.approval));
}

export function ownerRead(authority, path) {
  return route(authority, 'GET', path);
}

export function ownerGateway(directory, authority) {
  return ownerSocket(directory, async (method, path, bytes) => ({ result: await route(authority, method, path, bytes) }));
}

export async function ownerSocket(directory, exchange) {
  operatorDirectory(directory);
  const socket = join(directory, 'observer.sock');
  check(Buffer.byteLength(socket) < 104);
  const server = createServer({ maxHeaderSize: 4096 }, async (req, res) => {
    const timer = setTimeout(() => res.destroy(), 2000);
    try {
      const nonce = req.headers['x-arc-nonce'];
      const size = Number(req.headers['content-length'] ?? 0);
      check(/^[a-f0-9-]{36}$/.test(nonce) && !req.headers['transfer-encoding'] &&
        (req.method === 'GET' ? size === 0 : req.method === 'POST' && size > 0 && size <= 65536));
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      check(bytes.length === size && !res.destroyed);
      const { result, signature } = await exchange(req.method, req.url, bytes, nonce);
      check(Buffer.isBuffer(result) && result.length > 0 && result.length <= 65536);
      if (signature) res.setHeader('x-arc-proof', signature);
      res.writeHead(200, { 'cache-control': 'no-store', 'x-arc-nonce': nonce }).end(result);
    } catch { res.writeHead(409).end(); }
    finally { clearTimeout(timer); }
  });
  server.maxConnections = 8;
  server.maxRequestsPerSocket = 1;
  server.setTimeout(2000);
  server.listen(socket);
  await once(server, 'listening');
  try { await chmod(socket, 0o600); }
  catch (error) { server.close(); throw error; }
  return server;
}
