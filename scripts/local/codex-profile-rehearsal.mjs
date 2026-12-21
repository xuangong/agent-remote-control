// Native regression drill. Each attach uses a fresh app-server and the same disposable history.
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { controllerBuildProvenance } from '../lib/build-provenance.mjs';
import { message, startResponsesFixture } from '../../packages/agent-provider-codex/src/test-utils/native-responses-fixture.ts';

const [baseline, published] = process.argv.slice(2).map(path => resolve(path));
const fixture = await startResponsesFixture((_, i) => message('msg' + i, 'reply-' + i));
const hostAccess = { environment: {}, unixSockets: [join(fixture.cwd, 'local.sock')] };
const phases = [];
let handle;
async function attach(source, stage, reject = false, preserve = false) {
  const { revision } = await controllerBuildProvenance(source, {});
  const { CodexAppServerProvider } = await import(join(source, 'packages/agent-provider-codex/dist/index.js'));
  const provider = new CodexAppServerProvider({ env: fixture.env, requestTimeoutMs: 10000 });
  const phase = { stage, targetCommit: revision, preserve };
  phases.push(phase);
  let session;
  try {
    const open = () => handle
      ? provider.resumeSession(preserve ? handle : { ...handle, opaque: '{}' }, {}, { hostAccess })
      : provider.createSession({ sessionId: 'legacy', cwd: fixture.cwd, access: 'read_only', hostAccess });
    if (reject) {
      const before = fixture.requests.length;
      await assert.rejects(open(), e => e.code === -32600 && e.message.includes('Could not load saved permission profile `agent-remote`'));
      assert.equal(fixture.requests.length, before);
      phase.failureReason = 'resume-rejected';
      return;
    }
    session = await open();
    const info = await session.runtimeInfo();
    const sandbox = info.settings.find(s => s.id === 'sandbox');
    assert.equal(sandbox.value, 'readOnly');
    assert.equal(sandbox.mutable, false);
    assert.equal(JSON.parse(info.persistence.opaque).access, 'read_only');
    if (handle) assert.equal(info.persistence.sessionId, handle.sessionId);
    handle = info.persistence;
    const stream = session.observe();
    const index = fixture.requests.length;
    await session.sendMessage('message-' + index);
    let completed = false;
    for await (const event of stream) {
      if (event.type !== 'observation') continue;
      if (event.event.type === 'turn_completed') { completed = true; break; }
      assert.ok(!['turn_failed', 'turn_canceled'].includes(event.event.type));
    }
    assert.ok(completed);
    const page = await provider.readSessionHistory(handle.sessionId, { limit: 10 });
    assert.deepEqual(page.entries.map(e => e.text).reverse(), Array.from({ length: index + 1 }, (_, i) => ['message-' + i, 'reply-' + i]).flat());
    Object.assign(phase, { session: handle.sessionId, sandbox: sandbox.value, mutable: sandbox.mutable, entries: page.entries.length, failureReason: null });
  } finally { await session?.dispose(); await provider.dispose?.(); }
}
try {
  await attach(baseline, 'seed');
  await attach(published, 'verify', true);
  await attach(process.cwd(), 'candidate');
  await attach(baseline, 'restored', true);
  await attach(baseline, 'restored', false, true);
  console.log(JSON.stringify({ phases, publishedCompatible: false, idOnlyRollbackCompatible: false }));
} finally { await fixture.close(); }
