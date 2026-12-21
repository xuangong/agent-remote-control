// Throwaway transport identities and in-memory report storage. No output is a release receipt.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { codexBusinessSource } from './lib/codex-business-source.mjs';
import { authenticatedBusinessProbe, businessObserver } from './lib/business-observer.mjs';

function identity(root, name) {
  const key = join(root, name + '.key'), cert = join(root, name + '.crt'), config = join(root, name + '.cnf');
  writeFileSync(config, `[req]
distinguished_name=subject
prompt=no
x509_extensions=extensions
[subject]
CN=${name}
[extensions]
subjectAltName=IP:127.0.0.1
basicConstraints=critical,CA:FALSE
extendedKeyUsage=serverAuth,clientAuth
`);
  execFileSync('openssl', ['req', '-new', '-x509', '-nodes', '-days', '1', '-config', config,
    '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-keyout', key, '-out', cert], { timeout: 5000, stdio: 'pipe' });
  return { cert: readFileSync(cert), key: readFileSync(key) };
}

test('mutually authenticated business channel, durable attempt reservation and fail-closed observations', { timeout: 20000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'business-observer-'));
  let server;
  try {
    const owner = identity(root, 'owner'), observer = identity(root, 'observer'), outsider = identity(root, 'other');
    const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const request = { version: 1, releaseId: 'drill', host: digest(['probe-host']), installation: 'b'.repeat(64), generation: 2,
      baselineCommit: '1'.repeat(40), targetCommit: '2'.repeat(40), operationId: 'drill.0.verify.2', attemptId: randomUUID(), stage: 'verify' };
    const plan = { mode: 'live', approvedAt: Date.now(), request, openGeneration: 4, session: digest(['probe-session']) };
    const view = { mode: 'live', host: request.host, installation: request.installation, revision: request.targetCommit,
      generation: 4, phase: 'open', fenced: false, online: true, session: plan.session };
    let count = 0, tick = Date.now(), change = () => {};
    const retained = new Map();
    const options = { identity: { ...observer, peer: owner.cert }, journal: join(root, 'journal.sqlite'),
      now: () => tick, approved: () => plan, registration: () => structuredClone(view),
      async collect(binding, signal, policy) {
        count++;
        const rows = [{ id: 'a', role: 'assistant', turnId: 'old', text: 'seed' }], tasks = [];
        const source = codexBusinessSource({ sessionId: 'probe-session', allowedSockets: [],
          historyPrefix: [digest(['a', 'old', 'assistant', 'seed'])],
          ports: {
            history: () => structuredClone(rows), queue: () => [], tasks: () => tasks,
            resume: () => ({ mode: 'live', provider: 'codex', sessionId: 'probe-session', revision: view.revision,
              resumed: true, sandbox: 'readOnly', mutable: false, approval: 'never', networkBlocked: true, sockets: [] }),
            send({ challenge }) {
              rows.push({ id: 'b', role: 'user', turnId: 'new', text: challenge }, { id: 'c', role: 'assistant', turnId: 'new', text: challenge });
            },
            dispatch({ challenge, operationId }) {
              tasks.push({ id: 't', operationId, source: { nativeSessionId: 'probe-session', hostId: 'probe-host', providerId: 'codex' },
                task: { result: { outcome: 'finished', text: challenge } } });
              return { id: 't' };
            },
          } });
        const data = await source(binding, signal, policy);
        change(data);
        return data;
      } };
    async function listen() {
      server = businessObserver(options);
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
    }
    function probe(overrides = {}) {
      return authenticatedBusinessProbe(structuredClone(request), { identity: { ...owner, peer: observer.cert },
        hostname: '127.0.0.1', port: server.address().port, plan: structuredClone(plan), now: () => tick,
        retain: (hash, bytes) => retained.set(hash, JSON.parse(bytes)), ...overrides });
    }
    await listen();
    assert.ok((await probe({ identity: { ...outsider, peer: observer.cert } })).failureReason);
    assert.ok((await probe({ identity: { ...owner, peer: outsider.cert } })).failureReason);
    assert.equal((await probe({ now: () => tick + 45001 })).failureReason, 'expired-observation');
    assert.equal((await probe({ plan: { ...plan, mode: 'simulation' } })).failureReason, 'simulation-forbidden');
    const approval = plan.approvedAt;
    plan.approvedAt = tick - 45001;
    assert.equal((await probe({ plan: { ...plan, approvedAt: approval } })).failureReason, 'expired-observation');
    plan.approvedAt = approval;
    assert.equal(count, 0);
    view.installation = 'd'.repeat(64);
    assert.equal((await probe()).failureReason, 'wrong-target');
    assert.equal(count, 0);
    view.installation = request.installation;
    request.attemptId = randomUUID();
    change = data => { data.mode = 'simulation'; };
    assert.equal((await probe()).failureReason, 'simulation-forbidden');
    request.attemptId = randomUUID();
    change = () => { view.generation++; };
    assert.equal((await probe()).failureReason, 'wrong-target');
    view.generation--;
    request.attemptId = randomUUID();
    change = () => { tick += 45001; };
    assert.equal((await probe()).failureReason, 'expired-observation');
    assert.equal(retained.size, 0);
    plan.approvedAt = tick;
    request.attemptId = randomUUID();
    change = () => {};
    const pair = await Promise.all([probe(), probe()]);
    assert.equal(pair.filter(r => r.failureReason === null).length, 1);
    assert.equal(pair.filter(r => r.failureReason === 'duplicate-observation').length, 1);
    assert.equal(retained.size, 6);
    assert.ok([...retained.values()].every(r => r.observation.registration.host === request.host && r.observation.pin));
    await new Promise(resolve => server.close(resolve));
    await listen();
    assert.equal((await probe()).failureReason, 'duplicate-observation');
    assert.equal(count, 4);
  } finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
  }
});
