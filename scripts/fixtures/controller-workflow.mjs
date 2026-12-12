import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createServer } from 'node:net';
import { PNPM_VERSION, startProcess } from '../lib/dsh-debug-runtime.mjs';

/** A directory of this test's own, removed after it. */
export async function temporary(t) {
  const directory = await mkdtemp(join(tmpdir(), 'controller-start-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

/**
 * The launcher (scripts/start.mjs) in a copy of the repository whose pnpm, native CLIs and Controller are fixtures
 * (controller-tools.mjs); every fixture process records its PID in events.jsonl. The launcher is stopped after the test.
 */
export async function workflow(t, failCatalog = false, providers, bundled = false, failHost = false, bareScript = false) {
  // The launcher stops before its directory goes: it writes its log there and runs a copy of Node from there.
  let child;
  const created = await mkdtemp(join(tmpdir(), 'controller-start-'));
  t.after(async () => { await child?.stop(); await rm(created, { recursive: true, force: true }); });
  const directory = await realpath(created);
  const state = join(directory, 'state');
  await mkdir(join(directory, 'scripts/lib'), { recursive: true });
  for (const path of ['start.mjs', 'dsh-debug.mjs', 'lib/dsh-debug-runtime.mjs', 'lib/controller-options.mjs']) {
    await cp(new URL(`../${path}`, import.meta.url), join(directory, 'scripts', path));
  }
  const tool = new URL('./controller-tools.mjs', import.meta.url).href;
  async function executable(path, mode) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `#!${process.execPath}\nprocess.env.CONTROLLER_FIXTURE_MODE = ${JSON.stringify(mode)};\nimport(${JSON.stringify(tool)});\n`, { mode: 0o755 });
  }
  for (const name of ['pnpm', 'codex', 'claude', 'copilot', 'dsh']) await executable(join(directory, 'bin', name), name);
  // The launcher prioritizes Node's directory; keep it inside the fixture toolchain.
  await cp(process.execPath, join(directory, 'bin/node'));
  // A Node built with a shared libnode (Homebrew's) loads it from ../lib beside its binary; the copy finds it there too.
  const nodeLibraries = join(dirname(await realpath(process.execPath)), '../lib');
  for (const name of await readdir(nodeLibraries).catch(() => [])) {
    if (!/^libnode\./.test(name)) continue;
    await mkdir(join(directory, 'lib'), { recursive: true });
    await symlink(join(nodeLibraries, name), join(directory, 'lib', name));
  }
  await executable(join(directory, 'packages/agent-controller/dist/cli.js'), 'host');
  if (bareScript) await writeFile(join(directory, 'bin/copilot.mjs'), "console.log('GitHub Copilot CLI 1.0.83.');", { mode: 0o600 });
  await executable(join(state, 'dsh/tools', PNPM_VERSION, 'node_modules/.bin/pnpm'), 'pnpm');
  await mkdir(join(directory, 'packages/agent-remote-dsh'), { recursive: true });
  await writeFile(join(directory, 'packages/agent-remote-dsh/package.json'), '{"version":"0.1.0"}');
  await mkdir(join(directory, 'node_modules'), { recursive: true });
  if (!bundled) await writeFile(join(directory, 'node_modules/.modules.yaml'), '');
  const ports = await freeFixedPorts(3);
  const config = { codex: './bin/codex', claude: './bin/claude', dsh: './bin/dsh', workspace: '.', stateDir: './state',
    webPort: ports[0], relayPort: ports[1], dshPort: ports[2], ...(providers ? { providers, copilot: bareScript ? 'copilot.mjs' : bundled ? undefined : './bin/copilot', copilotHome: './copilot-home',
      ...Object.fromEntries(['codex', 'claude', 'dsh'].filter((id) => !providers.split(',').includes(id)).map((id) => [id, './missing-' + id])),
      ...(!providers.includes('dsh') ? { dshPort: ports[0] } : {}) } : {}) };
  await writeFile(join(directory, 'config.json'), JSON.stringify(config));
  const output = [];
  let announced;
  const said = new Promise((accept) => { announced = accept; });
  child = startProcess(join(directory, 'bin/node'), [join(directory, 'scripts/start.mjs'), '--config', join(directory, 'config.json')], {
    env: { ...process.env, PATH: join(directory, 'bin') + ':' + process.env.PATH, CONTROLLER_FIXTURE_ROOT: directory,
      CONTROLLER_FIXTURE_FAIL_CATALOG: failCatalog ? '1' : '0', CONTROLLER_FIXTURE_FAIL_HOST: failHost ? '1' : '0' },
    output: (line) => { output.push(line); if (line.startsWith('Remote Controller:')) announced(); }, stopTimeoutMs: 12000,
  });
  /**
   * The launcher's outcome: its ready file once it says where the Controller is, or a failure with its output when it exits first.
   * The launcher's own deadlines decide how long it may take; the test runner's per-test timeout is the outer bound.
   */
  const launched = async () => {
    const first = await Promise.race([said.then(() => 'ready'), child.finished.then(() => 'exited')]);
    assert.equal(first, 'ready', output.join('\n'));
    return JSON.parse(await readFile(join(state, 'ready.json'), 'utf8'));
  };
  return { directory, state, output, child, ports, launched };
}

/**
 * Ports for the launcher's services that no other test can take between this choice and the launcher's bind. A port the system
 * gives out (`listen(0)`) is an ephemeral one, which any test running beside this one may be given too as soon as the probe closes;
 * these come from below every system's ephemeral range (Linux starts at 32768, macOS at 49152), where nothing is handed out.
 */
async function freeFixedPorts(count) {
  const ports = [];
  while (ports.length < count) {
    const port = 20000 + Math.floor(Math.random() * 12000);
    if (ports.includes(port)) continue;
    const probe = createServer();
    const free = await new Promise((accept) => { probe.once('error', () => accept(false)); probe.listen(port, '127.0.0.1', () => accept(true)); });
    if (free) { await new Promise((accept) => probe.close(accept)); ports.push(port); }
  }
  return ports;
}
