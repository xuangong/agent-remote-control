// Disposable Devbox and Codex homes. Only the model endpoint is scripted.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { message, startResponsesFixture } from '../../packages/agent-provider-codex/src/test-utils/native-responses-fixture.ts';
import { controllerBuildProvenance } from '../lib/build-provenance.mjs';
import { prepareInstance, writeJson } from './instance.mjs';
import { controllerCli, controllerUplink, signInCommandLine } from './controller.mjs';
import { controllerEnvironment } from './environment.mjs';
import { startInstance } from './runner.mjs';

const [old, released, candidate] = [process.argv[2], process.argv[3], process.cwd()].map(path => resolve(path));
const digest = value => createHash('sha256').update(JSON.stringify([value])).digest('hex');
const fixture = await startResponsesFixture((request, index) => {
  const token = JSON.stringify(request.input.at(-1)).match(/probe-[a-f0-9-]+/)?.[0];
  return message('msg-' + index, 'reply-' + token);
});
const environment = { HOME: await mkdtemp('/private/tmp/gate-'), PATH: process.env.PATH, ARC_LOCAL_CODEX_ONLY: '1', LC_ALL: 'C' };
Object.assign(process.env, environment);
const instance = await prepareInstance(candidate, { ARC_LOCAL_ROOT: join(environment.HOME, 'local') });
const home = join(environment.HOME, '.codex');
await mkdir(home);
await copyFile(join(fixture.home, 'config.toml'), join(home, 'config.toml'));
const result = { releaseId: randomUUID(), phases: [], failureReason: null };
let address, source, installation, daemon, running, phase, pending;
const history = [], tasks = [];
async function cli(...args) {
  const { stdout } = await promisify(execFile)(process.execPath, [controllerCli(instance.record.source), ...args],
    { cwd: instance.workspace, env: controllerEnvironment(environment, instance), timeout: 15000 });
  return JSON.parse(stdout);
}
const api = (path, body) => cli('api', body ? 'POST' : 'GET', '/v1/' + path, ...(body ? ['--body', JSON.stringify(body)] : []));
async function until(read, ready) {
  const end = Date.now() + 18000;
  do {
    const value = await read();
    if (ready(value)) return value;
    await sleep(250);
  } while (Date.now() < end);
  throw new Error('deadline');
}
async function stop() {
  if (running) await running.close();
  running = undefined;
  if (daemon?.exitCode === null && !daemon.signalCode) {
    const closed = once(daemon, 'exit');
    daemon.kill();
    await closed;
  }
}
async function verifyHistory() {
  const page = await until(() => cli('session', 'read', address, '--limit', '10'),
    page => page.session.state === 'idle' && page.entries.length >= history.length * 2);
  assert.deepEqual(page.entries.map(e => e.text).reverse(), history.flatMap(t => [t, 'reply-' + t]));
  assert.equal(new Set(page.entries.map(e => e.id)).size, page.entries.length);
  phase.entries = page.entries.map(e => e.id);
}
async function enqueue() {
  // Keep only the Relay online while the owner's new message waits for the next Controller.
  const { createDevboxServer } = await import(join(instance.record.source, 'dist/devbox/server.mjs'));
  const server = await createDevboxServer({ origin: instance.record.origin, stateDir: instance.relay,
    webDist: join(instance.record.source, 'dist/relay/web'), journals: true });
  await server.listen(instance.record.port, '127.0.0.1');
  try {
    pending = { id: randomUUID(), ...source, text: 'probe-' + randomUUID() };
    const row = await api('outbox', pending);
    assert.equal(row.id, pending.id);
    assert.equal(row.status, 'waiting');
    phase.queued = pending.id;
  } finally { await server.close(); }
}
async function check(build, stage) {
  const { revision, dirty } = await controllerBuildProvenance(build, {});
  phase = { stage, targetCommit: revision, dirty };
  result.phases.push(phase);
  instance.record.source = build;
  await writeJson(instance.recordFile, instance.record);
  daemon = spawn('codex', ['app-server', '--listen', 'unix://'], { cwd: instance.workspace,
    env: { ...environment, CODEX_HOME: home, OPENAI_API_KEY: 'local-test' }, stdio: 'ignore' });
  await until(() => existsSync(join(home, 'app-server-control/app-server-control.sock')), Boolean);
  running = await startInstance({ directory: instance.directory, environment });
  phase.health = (await fetch(running.origin + '/health', { signal: AbortSignal.timeout(3000) })).status;
  assert.equal(phase.health, 200);
  await until(() => controllerUplink(build, instance), state => state === 'registered');
  await signInCommandLine(build, instance);
  const id = (await readFile(join(instance.controller, 'installation-id'), 'utf8')).trim();
  installation ??= id;
  assert.equal(id, installation);
  phase.installation = digest(id);
  if (pending) {
    phase.check = 'queued-message';
    history.push(pending.text);
    await verifyHistory();
    await until(() => api('outbox'), view => !view.entries.some(row => row.id === pending.id));
    phase.delivered = pending.id;
  }
  phase.check = 'fresh-message';
  const text = 'probe-' + randomUUID();
  history.push(text);
  if (!address) {
    address = (await cli('session', 'create', '--provider', 'codex', '--message', text)).session.address;
    const [hostId, providerId, nativeSessionId] = address.split('/');
    source = { hostId, providerId, nativeSessionId };
    result.host = digest(hostId);
    result.session = nativeSessionId;
  } else await cli('session', 'send', address, text);
  await verifyHistory();
  phase.check = 'team-result';
  const mission = 'probe-' + randomUUID();
  const dispatch = await api('remote/teams/create', { source: { ...source, title: 'Gate' }, operationId: randomUUID(), bot: { name: 'Probe', mission } });
  tasks.push({ id: dispatch.id, operationId: dispatch.operationId, answer: 'reply-' + mission });
  const view = await until(() => api('remote/teams'), view => view.teams.some(t => t.id === dispatch.id && t.task.result));
  for (const task of tasks) {
    const matches = view.teams.filter(t => t.operationId === task.operationId);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].id, task.id);
    assert.equal(matches[0].task.result.outcome, 'finished');
    assert.equal(matches[0].task.result.text, task.answer);
  }
  phase.tasks = tasks.map(t => t.id);
  const inventory = await api('remote/teams/maintenance/' + source.hostId);
  phase.generation = inventory.generation;
  assert.equal(inventory.fenced, false);
  assert.equal(inventory.phase, 'open');
  await stop();
  phase.check = 'passed';
}
try {
  await check(old, 'seed');
  await enqueue();
  await check(released, 'verify');
  await enqueue();
  await check(old, 'restored');
} catch (error) {
  result.failureReason = phase?.check === 'passed' ? 'enqueue' : phase?.check ?? 'setup';
  console.error('Rehearsal failed at', result.failureReason, error.code ?? error.name);
  process.exitCode = 1;
} finally {
  await stop();
  console.log(JSON.stringify(result));
  await fixture.close(); await rm(environment.HOME, { recursive: true, force: true });
}
