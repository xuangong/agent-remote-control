// The Mac forwards fixed reads only. The independent service signs each response for Swift.
import { createServer, request } from 'node:https';
import { channel, fingerprint } from './observer-channel.mjs';
import { ownerSocket } from './owner-gateway.mjs';

function check(ok) {
  if (!ok) throw Error('Mac observation channel unavailable');
}

function allowed(method, path, nonce) {
  check(method === 'GET' && /^\/v1\/(?:active|reports|(?:archive|inventory)\/[a-f0-9]{64})$/.test(path)
    && typeof nonce === 'string' && /^[a-f0-9-]{36}$/.test(nonce));
}

export function macOwnerEndpoint(identity, authority) {
  const pin = fingerprint(identity.peer);
  const server = createServer({ ...channel(identity), requestCert: true, handshakeTimeout: 2000,
    maxHeaderSize: 4096 }, async (req, res) => {
    const timer = setTimeout(() => res.destroy(), 2000);
    try {
      check(req.socket.authorized && req.socket.getPeerCertificate().fingerprint256 === pin
        && !req.headers['transfer-encoding'] && !Number(req.headers['content-length'] ?? 0));
      const nonce = req.headers['x-arc-nonce'];
      allowed(req.method, req.url, nonce);
      const { result, signature } = await authority.read(req.url, nonce);
      check(!res.destroyed && Buffer.isBuffer(result) && result.length > 0 && result.length <= 65536);
      res.writeHead(200, { 'x-arc-nonce': nonce, 'x-arc-proof': signature, 'cache-control': 'no-store' }).end(result);
    } catch { res.writeHead(409).end(); }
    finally { clearTimeout(timer); }
  });
  server.maxConnections = 8;
  server.maxRequestsPerSocket = 1;
  server.setTimeout(2000);
  return server;
}

export function macOwnerBridge(directory, { identity, hostname, port }) {
  const options = channel(identity);
  return ownerSocket(directory, async (method, path, _, nonce) => {
    allowed(method, path, nonce);
    const response = await new Promise((resolve, reject) => {
      const req = request({ ...options, hostname, port, method, path, agent: false,
        signal: AbortSignal.timeout(1900), headers: { 'x-arc-nonce': nonce } }, resolve);
      req.once('error', reject);
      req.end();
    });
    try {
      const signature = response.headers['x-arc-proof'];
      check(response.statusCode === 200 && response.headers['x-arc-nonce'] === nonce
        && typeof signature === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(signature));
      const chunks = [];
      let size = 0;
      for await (const chunk of response) {
        size += chunk.length;
        check(size <= 65536);
        chunks.push(chunk);
      }
      return { result: Buffer.concat(chunks), signature };
    } finally { response.destroy(); }
  });
}
