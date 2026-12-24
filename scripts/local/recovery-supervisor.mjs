// Disposable Unix socket and throwaway keys. No real owner credentials or service control.
import assert from 'node:assert/strict';
import { createHash, sign, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { ownerGateway } from '../lib/owner-gateway.mjs';
import { join } from 'node:path';
import { businessObserver } from '../lib/business-observer.mjs';
import { identity } from './observer-identity.mjs';
import { dispatchOnce, verifyRecovery } from '../lib/independent-update.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const encode = value => Buffer.from(JSON.stringify(value));
export async function lostDispatch(t, args, signer, seal, send) {
  const [request, reports, ports] = args;
  const directory = await realpath(await mkdtemp('/tmp/arc-socket-'));
  const context = await ports.active();
  const anchors = {};
  for (const [role, key] of Object.entries({ ...ports.publicKeys, recoverySigner: signer.publicKey }))
    anchors[role] = key.export({ type: 'spki', format: 'der' }).toString('base64');
  const { serviceSlice, serviceUid, binding, stateDir, launcher, launcherDigest, ownerFingerprint, oldConnection, writers } = request;
  const frozen = encode({ domain: 'arc-frozen-slice-v1', serviceSlice, serviceUid, binding, stateDir, launcher, launcherDigest, ownerFingerprint,
    oldConnection, writers, seal, previousBoot: context.previousBoot, currentBoot: context.currentBoot });
  const config = encode({ request, anchors, action: 'dispatch', offline: sha(frozen) });
  const pin = sha(config);
  const active = { ...context, configDigest: pin, exclusive: true, expiresAt: context.startedAt + 120000 };
  let count = 0, signed = 0, revoked = true, error;
  const authority = {
    snapshot: () => ({ active, revoked, now: Date.now() }),
    reports: () => reports,
    read: () => ports.read(),
    async retain(_, id, bytes) {
      try { await writeFile(join(directory, id), bytes, { flag: 'wx', flush: true }); }
      catch (e) { if (e.code !== 'EEXIST') throw e; }
    },
    archived: (_, id) => readFile(join(directory, id)),
    claim: (_, id, bytes) => writeFile(join(directory, id + '.claim'), bytes, { flag: 'wx', flush: true }),
    intent: (_, id) => readFile(join(directory, id + '.claim')),
    async signOnce(_, intent, bytes) {
      await writeFile(join(directory, intent.id + '.signed'), bytes, { flag: 'wx', flush: true });
      signed++;
      return sign(null, bytes, signer.privateKey);
    },
    async dispatchOnce(_, intent, approval) {
      await writeFile(join(directory, intent.id + '.sent'), encode(approval), { flag: 'wx', flush: true });
      count++;
      try { await send(approval); } catch (e) { error = e; }
      throw Error('lost acknowledgement');
    },
  };
  let server = await ownerGateway(directory, authority);
  t.after(async () => { server.close(); await rm(directory, { recursive: true, force: true }); });
  const attempt = () => dispatchOnce(directory, config, pin);
  await assert.rejects(attempt());
  revoked = false;
  for (const entry of Object.values(reports)) entry.signature = entry.signature.toString('base64');
  await assert.rejects(attempt()); // no independently archived offline measurement
  assert.equal(signed, 0);
  await writeFile(join(directory, sha(frozen)), frozen);
  const results = await Promise.allSettled([attempt(), attempt()]);
  if (error) throw error;
  assert.deepEqual(results.filter(r => r.status === 'fulfilled').map(r => r.value), ['unknown'], JSON.stringify(results.map(r => String(r.reason))));
  server.close();
  await once(server, 'close');
  server = await ownerGateway(directory, authority);
  await assert.rejects(attempt());
  assert.equal(count, 1);
  assert.equal(signed, 1);
  return { directory, config, pin };
}

// Real mutual TLS and receipt checks, with a disposable probe and synthetic business observations.
export async function checkBusiness({ directory, config, pin }, read) {
  const { request: dispatch } = JSON.parse(config);
  const { releaseId, targetCommit, hosts: [{ host, installation, generation, baselineCommit }] } = dispatch.plan;
  const request = { version: 1, releaseId, targetCommit, host, installation, generation, baselineCommit,
    stage: 'verify', operationId: [releaseId, 0, 'verify', generation].join('.'), attemptId: randomUUID(), independent: true };
  const owner = identity(directory, 'owner'), observer = identity(directory, 'observer');
  const session = sha(encode(['probe']));
  const plan = { mode: 'live', approvedAt: Date.now(), request, openGeneration: generation + 2, session };
  const registration = async () => {
    const { host, installation, revision, generation, phase, fenced, online } = await read();
    return { mode: 'live', host, installation, revision, generation, phase, fenced, online, session };
  };
  let probes = 0;
  const server = businessObserver({ identity: { ...observer, peer: owner.cert }, approved: () => plan, registration,
    journal: join(directory, 'probe.sqlite'),
    collect(binding) {
      probes++;
      const { operationId, attemptId } = binding;
      return { mode: 'live', binding, revision: targetCommit,
        session: { provider: 'codex', previous: session, current: session, resumed: true },
        permissions: { sandbox: 'readOnly', mutable: false, approval: 'never', networkBlocked: true, sockets: [], allowedSockets: [] },
        messages: { session, challenge: attemptId, sent: 1, reply: attemptId, received: 1 },
        teamTask: { operationId, attemptId, id: 'probe', resultId: 'probe', outcome: 'finished', results: 1, reply: attemptId },
        history: { before: ['seed'], after: ['seed', 'message', 'response'], added: ['message', 'response'] },
        queue: { before: [], after: [] } };
    } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const supervisor = {
      active: () => ({ exclusive: true, dispatchPin: pin, request, expiresAt: plan.approvedAt + 45000 }), now: Date.now,
      observer: () => ({ identity: { ...owner, peer: observer.cert }, hostname: '127.0.0.1', port: server.address().port,
        plan, retain: (hash, bytes) => writeFile(join(directory, hash), bytes, { flag: 'wx', flush: true }) }),
      accounting: (_, before, after) => {
        assert.deepEqual(before.progress, after.progress);
        return sha(encode([request, before.progress, after.progress]));
      },
    };
    const verify = read => verifyRecovery(directory, config, pin, request, { ...supervisor, read });
    assert.ok((await verify(async () => ({ ...await read(), connection: dispatch.connection }))).failureReason);
    assert.ok((await verify(async () => ({ ...await read(), isolatedUpdate: null }))).failureReason);
    assert.equal(probes, 0);
    const result = await verify(read);
    assert.equal(result.failureReason, null);
    for (const name of ['codexResume', 'permissions', 'messages', 'teamTask', 'history'])
      assert.equal(sha(await readFile(join(directory, result.evidence[name]))), result.evidence[name]);
    assert.ok((await verify(read)).failureReason);
    assert.equal(probes, 1);
  } finally { server.close(); }
}
