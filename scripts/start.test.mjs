import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { startProcess } from './lib/dsh-debug-runtime.mjs';
import { temporary, workflow } from './fixtures/controller-workflow.mjs';

const cli = fileURLToPath(new URL('./start.mjs', import.meta.url));
async function execute(t, args, env = process.env) {
  const output = [];
  const child = startProcess(process.execPath, [cli, ...args], { env, output: (line) => output.push(line) });
  t.after(() => child.stop());
  return { result: await child.finished, output: output.join('\n') };
}

test('help explains the complete startup without requiring native executables', async (t) => {
  const { result, output } = await execute(t, ['--help'], { PATH: '' });
  assert.equal(result.code, 0, output);
  for (const text of ['Codex', 'Claude', 'DSH', '--config', '--web-port', 'Ctrl+C']) assert.ok(output.includes(text), text);
});

test('invalid configuration fails before writing state or starting services', async (t) => {
  const directory = await temporary(t);
  const config = join(directory, 'config.json');
  await writeFile(config, JSON.stringify({ webPort: 6175, relayPort: 6175 }));
  const { result, output } = await execute(t, ['--config', config, '--state-dir', join(directory, 'state')]);
  assert.equal(result.code, 1);
  assert.match(output, /distinct ports/i);
  await assert.rejects(readFile(join(directory, 'state/run.lock/owner.json')), { code: 'ENOENT' });
});

test('configuration rejects credentials and unknown fields rather than silently ignoring them', async (t) => {
  const directory = await temporary(t);
  const config = join(directory, 'config.json');
  await writeFile(config, JSON.stringify({ remoteKey: 'private-test-value' }));
  const { result, output } = await execute(t, ['--config', config]);
  assert.equal(result.code, 1);
  assert.match(output, /Unknown configuration field: remoteKey/);
  assert.ok(!output.includes('private-test-value'));
});

test('occupied ports leave an existing listener and user material intact', async (t) => {
  const directory = await temporary(t);
  const server = createServer();
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { result, output } = await execute(t, ['--web-port', String(server.address().port), '--state-dir', directory]);
  assert.equal(result.code, 1);
  assert.match(output, /occupied/);
  assert.equal(server.listening, true);
});

test('an existing launcher lock is never replaced or removed', async (t) => {
  const directory = await temporary(t);
  await mkdir(join(directory, 'run.lock'));
  await writeFile(join(directory, 'run.lock/owner.json'), 'user-owned-lock');
  const { result, output } = await execute(t, ['--state-dir', directory]);
  assert.equal(result.code, 1);
  assert.match(output, /already in use/);
  assert.equal(await readFile(join(directory, 'run.lock/owner.json'), 'utf8'), 'user-owned-lock');
});

test('builds, pairs each Host, waits for a slower Broker, and prints the ready controller URL', async (t) => {
  const { directory, state, child, output, ports, launched } = await workflow(t);
  const ready = await launched();
  assert.equal(ready.consoleUrl, `http://127.0.0.1:${ports[0]}`);
  assert.deepEqual(ready.hosts.flatMap((host) => host.providers), ['codex', 'claude', 'dsh']);
  assert.ok(output.some((line) => line === `Remote Controller: ${ready.consoleUrl}`));
  const events = (await readFile(join(directory, 'events.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(events.filter((event) => event.pairing).length, 2);
  assert.ok(events.some((event) => event.pluginInstalled));
  assert.ok(!output.join('\n').includes('arc_fixture-private'));
  assert.ok(!(await readFile(ready.logFile, 'utf8')).includes('arc_fixture-private'));
  await child.stop();
  assert.equal((await child.finished).code, 0, output.join('\n'));
  const stopped = (await readFile(join(directory, 'events.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(stopped.some((event) => event.nativeClosedByHost));
  assert.ok(!stopped.some((event) => event.prematureNativeTerm));
  await assert.rejects(readFile(join(state, 'ready.json')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(state, 'run.lock/owner.json')), { code: 'ENOENT' });
  for (const port of ports) await assert.rejects(fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(1000) }));
});

test('a provider catalog failure prevents readiness and cleans up every owned listener', async (t) => {
  const { child, output, state, ports } = await workflow(t, true);
  assert.equal((await child.finished).code, 1);
  assert.match(output.join('\n'), /catalog unavailable/);
  assert.ok(!output.some((line) => line.startsWith('Remote Controller:')));
  await assert.rejects(readFile(join(state, 'ready.json')), { code: 'ENOENT' });
  for (const port of ports) await assert.rejects(fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(1000) }));
});

for (const providers of ['copilot', 'dsh', 'codex,claude,copilot,dsh']) {
  test(`starts only selected providers: ${providers}`, async (t) => {
    const { directory, child, output, launched } = await workflow(t, false, providers);
    const ready = await launched();
    assert.deepEqual(ready.hosts.flatMap((host) => host.providers), providers.split(','));
    const events = (await readFile(join(directory, 'events.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(events.some((event) => event.pluginInstalled), providers.includes('dsh'));
    if (providers.includes('copilot')) {
      assert.ok(events.some((event) => event.copilot === join(directory, 'bin/copilot') && event.copilotHome === join(directory, 'copilot-home')));
    }
    if (!providers.includes('dsh')) assert.equal(ready.dshUrl, undefined);
    await child.stop();
    assert.equal((await child.finished).code, 0, output.join('\n'));
  });
}

test('provider selections reject unknown, duplicate and empty entries', async () => {
  const { controllerOptions } = await import('./lib/controller-options.mjs');
  for (const providers of ['', 'copilot,copilot', 'unknown', 'copilot,']) {
    await assert.rejects(controllerOptions(['--providers', providers], '/tmp', '/tmp', {}), /provider/i);
  }
});

test('resolves bundled Copilot only after fresh dependency installation and build', async (t) => {
  const { directory, child, output, launched } = await workflow(t, false, 'copilot', true);
  await launched();
  const events = (await readFile(join(directory, 'events.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  const installed = events.findIndex((event) => event.installed);
  const built = events.findIndex((event) => event.built);
  const version = events.findIndex((event) => event.version === 'copilot');
  assert.ok(installed >= 0 && built > installed && version > built);
  await child.stop();
  assert.equal((await child.finished).code, 0, output.join('\n'));
});

test('a native Host exit during readiness fails the launcher and cleans up owned listeners', async (t) => {
  const { child, output, state, ports } = await workflow(t, false, 'copilot', false, true);
  assert.equal((await child.finished).code, 1, output.join('\n'));
  assert.match(output.join('\n'), /Agent Host exited/);
  assert.ok(!output.some((line) => line.startsWith('Remote Controller:')));
  await assert.rejects(readFile(join(state, 'ready.json')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(state, 'run.lock/owner.json')), { code: 'ENOENT' });
  for (const port of ports.slice(0, 2)) await assert.rejects(fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(1000) }));
});

test('resolves a bare readable Copilot JavaScript entry from PATH in the launcher', async (t) => {
  const { directory, child, output, launched } = await workflow(t, false, 'copilot', false, false, true);
  await launched();
  const events = (await readFile(join(directory, 'events.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(events.some((event) => event.copilot === join(directory, 'bin/copilot.mjs')));
  await child.stop();
  assert.equal((await child.finished).code, 0, output.join('\n'));
});
