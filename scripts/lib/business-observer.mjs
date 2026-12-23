// Independent operator channel. No Relay account, Controller credentials or network address in a release request.
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { createServer, request as post } from 'node:https';
import { DatabaseSync } from 'node:sqlite';
import { checkServerIdentity } from 'node:tls';
import { isDeepStrictEqual as same } from 'node:util';
import { businessProbe } from './business-probe.mjs';

const path = '/v1/codex-business';
const lifetime = 45000;
const fingerprint = cert => new X509Certificate(cert).fingerprint256;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const validId = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);

class Refusal extends Error {}
function requireFact(ok, code) {
  if (!ok) throw new Refusal(code);
}
const reason = error => error instanceof Refusal ? error.message : 'business-observer-unavailable';

function checkBinding(request, approved) {
  const { version, releaseId, targetCommit, baselineCommit, host, installation, generation, stage, operationId, attemptId } = request;
  const cursor = operationId?.split('.')[1];
  requireFact(same(request, approved) && same(request, { version, releaseId, targetCommit, baselineCommit,
    host, installation, generation, stage, operationId, attemptId, ...(request.independent === true && { independent: true }) }) && version === 1 && uuid(attemptId)
    && typeof releaseId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(releaseId)
    && [targetCommit, baselineCommit].every(v => typeof v === 'string' && /^[a-f0-9]{40}$/.test(v)) && targetCommit !== baselineCommit
    && validId(host) && validId(installation) && Number.isSafeInteger(generation) && generation > 0
    && ['verify', 'final', 'restored'].includes(stage) && /^(0|[1-9]\d*)$/.test(cursor)
    && operationId === [releaseId, cursor, stage, generation].join('.'), 'wrong-target');
}

function fresh(start, end, now) {
  requireFact(Number.isSafeInteger(start) && Number.isSafeInteger(end)
    && start <= end && end <= now && now - start <= lifetime, 'expired-observation');
}

// Each driver attempt may pass several stages. Reserve before any business operation, even on disconnect.
function reserve(file, request, nonce) {
  requireFact(typeof file === 'string' && file.startsWith('/'), 'missing-journal');
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS spent (attempt TEXT PRIMARY KEY, nonce TEXT UNIQUE)');
    const key = digest([request.attemptId, request.stage]);
    requireFact(db.prepare('INSERT OR IGNORE INTO spent VALUES (?, ?)').run(key, nonce).changes === 1, 'duplicate-observation');
  } finally { db.close(); }
}

async function json(stream, limit) {
  const parts = [];
  let size = 0;
  for await (const part of stream) {
    size += part.length;
    requireFact(size <= limit, 'oversize-observation');
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

function channel({ cert, key, peer }) {
  return { cert, key, ca: peer, rejectUnauthorized: true, minVersion: 'TLSv1.3' };
}

function checkRegistration(row, plan) {
  const r = plan.request;
  const { host, installation, revision, generation, phase, fenced, online, session, mode } = row;
  requireFact(same(row, { host, installation, revision, generation, phase, fenced, online, session, mode }), 'invalid-registration');
  requireFact(row.host === r.host && row.installation === r.installation
    && row.revision === (r.stage === 'restored' ? r.baselineCommit : r.targetCommit)
    && Number.isSafeInteger(plan.openGeneration) && plan.openGeneration > 0 && row.generation === plan.openGeneration
    && row.phase === 'open' && row.fenced === false && row.online === true
    && row.session === plan.session && validId(plan.session), 'wrong-target');
  requireFact(row.mode === 'live' && plan.mode === 'live', 'simulation-forbidden');
}

/** Load the current approved attempt independently. The source has no update, recovery or signing capability. */
export function businessObserver({ identity, journal, approved, registration, collect, now = Date.now }) {
  const pin = fingerprint(identity.peer);
  const server = createServer({ ...channel(identity), requestCert: true, handshakeTimeout: 5000 }, async (req, res) => {
    const abort = new AbortController();
    const timer = setTimeout(() => { abort.abort(); res.destroy(); }, lifetime);
    res.on('close', () => abort.abort());
    try {
      requireFact(req.socket.authorized && req.socket.getPeerCertificate().fingerprint256 === pin
        && req.method === 'POST' && req.url === path, 'unauthorized-observer');
      const { request, nonce, issuedAt } = await json(req, 4096);
      const plan = structuredClone(await approved());
      checkBinding(request, plan.request);
      requireFact(uuid(nonce), 'invalid-challenge');
      const started = now();
      fresh(issuedAt, started, started);
      fresh(plan.approvedAt, started, started);
      reserve(journal, request, nonce);
      const before = structuredClone(await registration(abort.signal));
      checkRegistration(before, plan);
      fresh(issuedAt, now(), now());
      abort.signal.throwIfAborted();
      const data = await collect(structuredClone(request), abort.signal, structuredClone(plan));
      const after = structuredClone(await registration(abort.signal));
      checkRegistration(after, plan);
      requireFact(same(before, after) && same(plan, await approved()), 'changed-target');
      requireFact(data.mode === 'live', 'simulation-forbidden');
      requireFact(same(data.binding, request) && data.revision === before.revision && data.session?.previous === plan.session, 'wrong-target');
      const completed = now();
      fresh(issuedAt, completed, now());
      fresh(plan.approvedAt, completed, now());
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ nonce, started, completed, registration: after, data }));
    } catch (error) {
      res.writeHead(409).end(JSON.stringify({ failureReason: reason(error) }));
    } finally { clearTimeout(timer); }
  });
  server.requestTimeout = 10000;
  return server;
}

/** The driver owns the destination and the independent approved inventory. No redirects or pooled connections. */
export async function authenticatedBusinessProbe(request, { identity, hostname, port, plan, retain, now = Date.now }) {
  try {
    checkBinding(request, plan.request);
    requireFact(plan.mode === 'live', 'simulation-forbidden');
    const pin = fingerprint(identity.peer);
    const nonce = randomUUID(), issuedAt = now();
    fresh(plan.approvedAt, issuedAt, issuedAt);
    const response = await new Promise((resolve, reject) => {
      const req = post({ ...channel(identity), hostname, port, path, method: 'POST', agent: false,
        signal: AbortSignal.timeout(lifetime), headers: { 'content-type': 'application/json' },
        checkServerIdentity(name, cert) {
          return checkServerIdentity(name, cert) ?? (cert.fingerprint256 !== pin ? new Error('Incorrect observer') : undefined);
        },
      }, resolve);
      req.once('error', reject);
      req.end(JSON.stringify({ request, nonce, issuedAt }));
    });
    const body = await json(response, 256 * 1024);
    if (response.statusCode !== 200) {
      requireFact(false, /^[a-z][a-z-]{1,62}$/.test(body.failureReason) ? body.failureReason : 'observation-refused');
    }
    requireFact(body.nonce === nonce && body.started >= issuedAt && same(body.data.binding, request), 'wrong-challenge');
    fresh(body.started, body.completed, now());
    fresh(issuedAt, body.completed, now());
    checkRegistration(body.registration, plan);
    requireFact(body.data.mode === 'live', 'simulation-forbidden');
    requireFact(body.data.session?.previous === plan.session, 'wrong-target');
    const observation = { nonce, issuedAt, started: body.started, completed: body.completed, pin, registration: body.registration };
    const receipt = await businessProbe(request, () => ({ ...body.data, observation }), retain);
    fresh(issuedAt, body.completed, now());
    fresh(plan.approvedAt, body.completed, now());
    return receipt;
  } catch (error) {
    return { ...request, evidence: {}, failureReason: reason(error) };
  }
}
