// Independent subprocesses share only this disposable Unix socket and SQLite journal.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { checks } from './lib/owner-release.mjs';
import { ownerExecutor } from './local/owner-executor.mjs';

test('two concurrent updates, one reversal and a returning installation in a single resume', { timeout: 30000 }, async t => {
  const root = mkdtempSync('/tmp/owner-fleet-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const hosts = [1, 2, 3].map(i => ({ host: String(i).repeat(64), installation: String(i + 3).repeat(64),
    generation: 2, baselineCommit: 'b'.repeat(40) }));
  const plan = { releaseId: 'isolated', targetCommit: 'a'.repeat(40), hosts };
  const writes = [], reversals = [];
  let offline = true;
  const barrier = Promise.withResolvers();
  const executor = await ownerExecutor(t, root, plan, async request => {
    const { host, stage } = request;
    let failureReason = null;
    if (stage === 'preflight' && host === hosts[2].host && offline) {
      offline = false;
      failureReason = 'offline';
    }
    if (stage === 'maintain') {
      writes.push(host);
      if (writes.length === 2) barrier.resolve();
      await barrier.promise;
    }
    if (stage === 'verify' && host === hosts[0].host) failureReason = 'business-failed';
    if (stage === 'rollback') reversals.push(host);
    const evidence = Object.fromEntries(checks[stage].map(key => [key, 'e'.repeat(64)]));
    return { ...request, evidence, failureReason };
  });
  const state = await executor.run('resume', 1);
  assert.deepEqual(writes.slice(0, 2).sort(), hosts.slice(0, 2).map(row => row.host));
  assert.deepEqual(writes.slice(2), [hosts[2].host]);
  assert.deepEqual(reversals, [hosts[0].host]);
  assert.deepEqual(state.installations.map(row => row.status), ['rolledBack', 'verified', 'verified']);
  assert.equal(state.status, 'failed');
});
