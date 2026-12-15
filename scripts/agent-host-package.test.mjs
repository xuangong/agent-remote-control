import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { packageManager } from './lib/package-manager.mjs';

const root = resolve(import.meta.dirname, '..');
const exec = promisify(execFile);
const require = createRequire(join(root, 'packages/agent-controller/package.json'));
const { WebSocketServer } = require('ws');
const hostManifest = JSON.parse(await readFile(join(root, 'packages/agent-controller/package.json'), 'utf8'));
const artifact = process.env.AGENT_HOST_PACKAGE ?? join(root, `dist/agent-remote-controller/orchardworks-agent-remote-controller-${hostManifest.version}.tgz`);

test('packs the public Controller name with the unchanged command and npm registry target', { timeout: 15000 }, async () => {
  const { stdout } = await exec('tar', ['-xOf', artifact, 'package/package.json'], { timeout: 10000 });
  const manifest = JSON.parse(stdout);
  assert.equal(manifest.name, '@orchardworks/agent-remote-controller');
  assert.equal(manifest.name, hostManifest.name);
  assert.equal(manifest.version, hostManifest.version);
  assert.deepEqual(manifest.repository, { type: 'git', url: 'git+https://github.com/xuangong/agent-remote-control.git', directory: 'packages/agent-controller' });
  assert.notEqual(manifest.private, true);
  assert.deepEqual(manifest.publishConfig, { access: 'public', registry: 'https://registry.npmjs.org/' });
  assert.deepEqual(manifest.os, ['darwin', 'linux', 'win32']);
  assert.deepEqual(manifest.bin, { 'agent-remote-controller': 'dist/launcher.js' });
  assert.ok(Object.values(manifest.dependencies).every(version => !version.startsWith('workspace:')));
  assert.equal(manifest.dependencies['@opencode/client'], '2.0.25');
  const plugin = await exec('tar', ['-xOf', artifact, 'package/dist/bridge-plugin.mjs'], { timeout: 10000, maxBuffer: 2 * 1024 * 1024 });
  assert.ok(plugin.stdout.length > 1000);
  const skill = await exec('tar', ['-xOf', artifact, 'package/dist/skills/agent-remote/skills/agent-remote/SKILL.md'], { timeout: 10000 });
  assert.match(skill.stdout, /^---\nname: agent-remote\n/);
  const skillPlugin = await exec('tar', ['-xOf', artifact, 'package/dist/skills/agent-remote/.claude-plugin/plugin.json'], { timeout: 10000 });
  assert.equal(JSON.parse(skillPlugin.stdout).name, 'agent-remote');
});

/** What the updater of Controllers 0.3.57 and 0.3.58 runs on a downloaded release: an online npm install, which the stuck Hosts need to pass. */
const updaterBefore0361 = archive => ['install', '--prefix', 'stage', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock', archive];
/** This updater's install: the same, offline. */
const updaterNow = archive => ['install', '--prefix', 'stage', '--offline', '--no-update-notifier', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock', archive];

test('carries every dependency and declares nothing a registry must supply, so any updater installs it with the registry silent', { timeout: 180000 }, async () => {
  const { stdout } = await exec('tar', ['-xOf', artifact, 'package/package.json'], { timeout: 10000 });
  const manifest = JSON.parse(stdout);
  assert.deepEqual([...manifest.bundleDependencies].sort(), Object.keys(manifest.dependencies).sort());
  assert.equal(manifest.optionalDependencies, undefined);
  assert.equal(manifest.peerDependencies, undefined);
  const listing = (await exec('tar', ['-tzf', artifact], { timeout: 30000, maxBuffer: 64 * 1024 * 1024 })).stdout.split('\n');
  for (const name of Object.keys(manifest.dependencies)) assert.ok(listing.includes(`package/node_modules/${name}/package.json`), name);
  assert.deepEqual(listing.filter(path => /\.node$|\/binding\.gyp$/.test(path)), []);
  const directory = await mkdtemp(join(tmpdir(), 'agent host offline '));
  try {
    await mkdir(join(directory, 'unpacked'));
    await exec('tar', ['-xzf', artifact, '-C', join(directory, 'unpacked')], { timeout: 60000 });
    const scripted = [], optional = [];
    for (const path of listing.filter(path => /^package\/node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/.test(path))) {
      const bundled = JSON.parse(await readFile(join(directory, 'unpacked', path), 'utf8'));
      // A bundled package never receives its optional platform packages, so one with an install script would build from source.
      if (['preinstall', 'install', 'postinstall'].some(name => bundled.scripts?.[name]) || bundled.gypfile) scripted.push(bundled.name);
      if (bundled.name === '@github/copilot' && bundled.optionalDependencies) optional.push(bundled.name);
    }
    assert.deepEqual(scripted, []);
    // The Copilot runtime (about 300 MB) is prepared by the Controller in its state directory, never by an npm install of this package.
    assert.deepEqual(optional, []);
    for (const [name, args, allowed] of [['before 0.3.61', updaterBefore0361, ['/npm']], ['now', updaterNow, []]]) {
      const run = join(directory, name); await mkdir(run);
      const requests = [];
      // A registry that accepts each request and never answers: the slow mirror of the stuck Hosts, at its worst.
      const registry = createServer(request => { requests.push(request.url); });
      registry.listen(0, '127.0.0.1'); await once(registry, 'listening');
      const started = Date.now();
      try {
        await exec(...packageManager('npm', args(artifact)), { cwd: run, timeout: 120000, maxBuffer: 4 * 1024 * 1024,
          env: { ...process.env, npm_config_registry: `http://127.0.0.1:${registry.address().port}/`, npm_config_cache: join(run, 'empty cache') } });
      } finally { registry.closeAllConnections(); registry.close(); }
      // npm's own check for a newer npm is the one request; npm does not wait for its answer.
      assert.deepEqual(requests.filter(url => !allowed.includes(url)), [], name);
      assert.ok(Date.now() - started < 60000, `${name}: ${Date.now() - started} ms`);
      const help = await exec(process.execPath, [join(run, 'stage/node_modules/@orchardworks/agent-remote-controller/dist/cli.js'), '--help'], { cwd: run, timeout: 30000 });
      assert.match(help.stdout, /Usage: agent-remote-controller/, name);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

const npmCache = (await exec(...packageManager('npm', ['config', 'get', 'cache']), { timeout: 30000 })).stdout.trim();

test('installs the tarball independently and manages a paired daemon from a path containing spaces', { timeout: 300000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'agent host installed '));
  const prefix = join(directory, 'prefix with spaces');
  const state = join(directory, 'state');
  const windows = process.platform === 'win32';
  const packageRoot = join(prefix, windows ? 'node_modules/@orchardworks/agent-remote-controller' : 'lib/node_modules/@orchardworks/agent-remote-controller');
  const bin = join(prefix, windows ? 'agent-remote-controller.cmd' : 'bin/agent-remote-controller');
  const home = join(directory, 'home'); await mkdir(home);
  const env = { PATH: process.env.PATH, PATHEXT: process.env.PATHEXT, HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData/Roaming'), SystemRoot: process.env.SystemRoot,
    TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR, AGENT_HOST_STATE_DIR: state,
    AGENT_HOST_PROVIDERS: 'codex', AGENT_HOST_WORKSPACE: directory,
    AGENT_HOST_CLAUDE_HOME: join(home, 'claude'), AGENT_HOST_COPILOT_HOME: join(home, 'copilot'),
    // The Controller fetches Copilot's runtime with npm; it uses this machine's registry and cache rather than the empty home's defaults.
    npm_config_registry: process.env.npm_config_registry ?? 'https://mirrors.cloud.tencent.com/npm/', npm_config_cache: npmCache };
  if (process.platform === 'linux') Object.assign(env, { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
    DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config') });
  const run = async (args, overrides = {}) => {
    try { return await exec(windows ? process.execPath : bin, windows ? [join(packageRoot, 'dist/launcher.js'), ...args] : args,
      { cwd: directory, env: { ...env, ...overrides }, timeout: 60000 }); }
    catch (error) {
      const log = await readFile(join(state, 'agent-host.log'), 'utf8').catch(() => '');
      throw new Error(`${error.message}\n${error.stdout ?? ''}${error.stderr ?? ''}\nDaemon diagnostics: ${log}`, { cause: error });
    }
  };
  t.after(async () => {
    const daemon = JSON.parse(await readFile(join(state, 'daemon.json'), 'utf8').catch(() => 'null'));
    if (['darwin', 'linux', 'win32'].includes(process.platform)) { try { await run(['autostart', 'disable']); } catch {} }
    try { await run(['stop']); } catch {}
    if (daemon) {
      try { process.kill(daemon.pid, 'SIGTERM'); } catch {}
      await waitFor(async () => {
        try { process.kill(daemon.pid, 0); return false; } catch { return true; }
      });
    }
    await rm(directory, { recursive: true, force: true });
  });
  await exec(...packageManager('npm', ['install', '--global', '--prefix', prefix, artifact,
    '--registry', process.env.npm_config_registry ?? 'https://mirrors.cloud.tencent.com/npm/', '--no-audit', '--no-fund']),
    { cwd: directory, timeout: 120000, maxBuffer: 4 * 1024 * 1024 });
  assert.match((await run(['--help'])).stdout, /Usage: agent-remote-controller/);
  assert.match((await run(['--help'])).stdout, /autostart/);
  if (process.env.AGENT_OPENCODE_TEST_EXECUTABLE) {
    const managed = await exec(process.execPath, ['--test', '--test-timeout=60000', join(root, 'scripts/opencode-managed-server-native.test.mjs')], {
      cwd: directory, env: { ...env, AGENT_OPENCODE_TEST_EXECUTABLE: process.env.AGENT_OPENCODE_TEST_EXECUTABLE,
        AGENT_HOST_TEST_CLI: join(packageRoot, 'dist/cli.js') }, timeout: 70000, maxBuffer: 128 * 1024,
    });
    assert.match(managed.stdout, /pass 1/);
    t.diagnostic('Installed Controller package passed the isolated native OpenCode lifecycle smoke.');
  }
  if (windows) {
    const shim = await exec(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `""${bin}" --help"`],
      { cwd: directory, env, windowsVerbatimArguments: true, timeout: 10000 });
    assert.match(shim.stdout, /Usage: agent-remote-controller/);
    const powershellRun = exec(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(prefix, 'agent-remote-controller.ps1'), '--help'],
      { cwd: directory, env, timeout: 10000, windowsHide: true });
    // This invocation does not provide pipeline input.
    powershellRun.child.stdin.end();
    const powershell = await powershellRun;
    assert.match(powershell.stdout, /Usage: agent-remote-controller/, powershell.stderr);
  }
  const manifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(manifest.name, '@orchardworks/agent-remote-controller');
  assert.deepEqual(Object.keys(manifest.bin), ['agent-remote-controller']);
  assert.ok(Object.values(manifest.dependencies).every(version => !version.startsWith('workspace:')));
  assert.equal(manifest.dependencies['@opencode/client'], '2.0.25');
  assert.ok(Object.keys(manifest.dependencies).every(name => !name.startsWith('@orchardworks/')));
  const callbackSetup = JSON.parse((await run(['opencode', 'callbacks', 'setup', join(directory, 'private callbacks')])).stdout);
  const nativeCallbackConfig = JSON.parse(await readFile(callbackSetup.nativeConfigPath, 'utf8'));
  assert.equal(nativeCallbackConfig.plugins[0].options.configPath, callbackSetup.configPath);
  assert.ok((await readFile(new URL('server.js', nativeCallbackConfig.plugins[0].package.replace(/\/?$/, '/')), 'utf8')).length > 1000);
  await assert.rejects(run(['opencode', 'callbacks', 'setup', join(directory, 'private callbacks')]));
  await assert.rejects(run(['start']), /AGENT_HOST_SERVER and AGENT_HOST_REMOTE_KEY are required/);
  await assert.rejects(run(['start'], { AGENT_HOST_REMOTE_KEY: 'key-without-relay' }), /Set AGENT_HOST_SERVER and AGENT_HOST_REMOTE_KEY together/);
  for (const [provider, version] of [['codex', 'codex-cli 0.162.0'], ['claude', '2.1.247 (Claude Code)']]) {
    const executable = join(directory, `${provider}.cjs`);
    await writeFile(executable, `#!/usr/bin/env node\nconsole.log(${JSON.stringify(version)});\n`, { mode: 0o755 });
    env[`AGENT_HOST_${provider.toUpperCase()}`] = executable;
  }
  const nativeServer = createServer((request, response) => {
    if (request.url !== '/api/info') { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ version: '2.0.25', pid: process.pid, urls: [], paths: { tmp: directory } }));
  });
  await new Promise(resolve => nativeServer.listen(0, '127.0.0.1', resolve));
  t.after(async () => { nativeServer.closeAllConnections(); await new Promise(resolve => nativeServer.close(resolve)); });
  env.AGENT_HOST_OPENCODE_URL = `http://127.0.0.1:${nativeServer.address().port}`;
  // Exercise the separately shipped helper and installed public SDK outside the repository.
  const catalog = await exec(process.execPath, [join(packageRoot, 'dist/catalog-worker.js'), 'list'],
    { cwd: directory, env: { ...env, CLAUDE_CONFIG_DIR: env.AGENT_HOST_CLAUDE_HOME }, timeout: 10000 });
  assert.deepEqual(JSON.parse(catalog.stdout), []);
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  t.after(async () => {
    for (const client of server.clients) client.terminate();
    await new Promise(resolve => server.close(resolve));
  });
  const registrations = [];
  let rejectRegistration = windows;
  let sendHeartbeats = true, providerSnapshot;
  const diagnosticLog = async () => (await readFile(join(state, 'agent-host.log'), 'utf8')).split('\n').flatMap(line => {
    try { const event = JSON.parse(line); return typeof event.event === 'string' && event.event.startsWith('uplink_') ? [event] : []; }
    catch { return []; }
  });
  server.on('connection', socket => {
    let heartbeat;
    socket.once('close', () => clearInterval(heartbeat));
    socket.on('message', raw => {
      const message = JSON.parse(String(raw));
      if (message.type === 'provider_snapshot') providerSnapshot = message.providers;
      if (message.type === 'register') {
        if (rejectRegistration) { socket.close(1008, 'Invalid pairing key'); return; }
        registrations.push(message);
        socket.send(JSON.stringify({ uplinkVersion: 2, type: 'registered', hostId: 'package-smoke-host', heartbeat: { intervalMs: 1000, timeoutMs: 500 } }));
        heartbeat = setInterval(() => {
          if (sendHeartbeats && socket.readyState === 1) socket.send(JSON.stringify({ uplinkVersion: 2, type: 'heartbeat', nonce: String(Date.now()) }));
        }, 1000);
      }
    });
  });
  const connection = { AGENT_HOST_SERVER: `http://127.0.0.1:${server.address().port}`, AGENT_HOST_REMOTE_KEY: 'local-package-test-key' };
  if (windows) {
    const started = Date.now();
    await assert.rejects(run(['start'], connection), error => {
      assert.match(error.cause.stderr, /authorization was rejected/);
      assert.match(error.cause.stderr, /Generate a new pairing key/);
      assert.ok(!error.cause.stderr.includes(connection.AGENT_HOST_REMOTE_KEY));
      return true;
    });
    assert.ok(Date.now() - started < 20000, 'An exited login daemon must not wait for the readiness deadline');
    rejectRegistration = false;
  }
  assert.match((await run(['start'], connection)).stdout, /daemon started/);
  await waitFor(async () => /uplink: registered/.test((await run(['status'])).stdout));
  const management = JSON.parse(await readFile(join(state, 'daemon.json'), 'utf8'));
  const denied = await new Promise((resolve, reject) => {
    const socket = createConnection(management.socket); let output = '';
    socket.setTimeout(5000, () => socket.destroy(new Error('Management test timed out')));
    socket.on('error', reject);
    socket.on('connect', () => {
      socket.write('{"action":"stop",');
      socket.write('"token":"wrong-token"}\n');
    });
    socket.on('data', chunk => { output += chunk; });
    socket.on('close', () => { try { resolve(JSON.parse(output)); } catch (error) { reject(error); } });
  });
  assert.deepEqual(denied, { error: 'Unauthorized local management request.' });
  assert.match((await run(['status'])).stdout, /uplink: registered/);
  assert.deepEqual(registrations[0].providers, []);
  // Copilot joins once the Controller has prepared its native runtime in the state directory; the package never carries it.
  // A provider that becomes available after registration reaches the Relay as a provider snapshot.
  const available = () => (providerSnapshot ?? registrations.at(-1).providers).map(provider => provider.providerId);
  await waitFor(() => available().includes('copilot'), 120000);
  assert.deepEqual(available(), ['codex', 'claude', 'copilot', 'opencode', 'pi']);
  const copilotLoader = JSON.parse(await readFile(join(packageRoot, 'node_modules/@github/copilot/package.json'), 'utf8'));
  assert.equal(JSON.parse(await readFile(join(state, 'copilot-runtime', copilotLoader.version, 'ready.json'), 'utf8')).version, copilotLoader.version);
  const buildInfo = JSON.parse(await readFile(join(packageRoot, 'build-info.json'), 'utf8'));
  assert.deepEqual(registrations.at(-1).controller, {
    version: manifest.version, revision: buildInfo.revision, platform: process.platform,
    arch: process.arch, nodeMajor: Number(process.versions.node.split('.')[0]), remoteUpdate: !buildInfo.dirty,
  });
  assert.ok(Number.isInteger(management.launcherPid));
  assert.notEqual(management.launcherPid, management.pid);
  assert.equal(registrations.at(-1).installationId, registrations[0].installationId);
  const saved = JSON.parse(await readFile(join(state, 'connection.json'), 'utf8'));
  assert.equal(saved.remoteKey, connection.AGENT_HOST_REMOTE_KEY);
  const beforeHeartbeatTimeout = registrations.length;
  sendHeartbeats = false;
  await waitFor(async () => (await diagnosticLog()).some(event => event.event === 'uplink_disconnected' && event.reason === 'heartbeat_timeout'));
  sendHeartbeats = true;
  await waitFor(async () => registrations.length > beforeHeartbeatTimeout && /uplink: registered/.test((await run(['status'])).stdout));
  const timeoutEvent = (await diagnosticLog()).find(event => event.reason === 'heartbeat_timeout');
  // The uplink tolerates one missed beat: two intervals and one acknowledgement timeout of the Relay's 1000/500 ms heartbeat
  // (heartbeatSilenceMs in agent-session-runtime's uplink-patience.ts, since 2026-12-05).
  assert.equal(timeoutEvent.heartbeatTimeoutMs, 2 * 1000 + 500);
  assert.ok(Number.isFinite(Date.parse(timeoutEvent.timestamp)));
  assert.ok(Number.isInteger(timeoutEvent.pid));
  assert.ok((await diagnosticLog()).some(event => event.event === 'uplink_reconnect_scheduled' && event.retryDelayMs > 0));
  const beforeReportedTimeout = registrations.length;
  for (const socket of server.clients) socket.close(1012, 'Host heartbeat timed out');
  await waitFor(async () => registrations.length > beforeReportedTimeout && /uplink: registered/.test((await run(['status'])).stdout));
  assert.ok((await diagnosticLog()).some(event => event.event === 'uplink_disconnected' && event.reason === 'socket_closed'
    && event.closeCode === 1012 && event.peerReason === 'heartbeat_timeout'));
  const beforePeerClose = registrations.length;
  for (const socket of server.clients) socket.close(1012, `private peer text ${connection.AGENT_HOST_REMOTE_KEY}`);
  await waitFor(async () => registrations.length > beforePeerClose && /uplink: registered/.test((await run(['status'])).stdout));
  assert.ok((await diagnosticLog()).some(event => event.event === 'uplink_disconnected' && event.closeCode === 1012));
  assert.match((await run(['pair'], { ...connection, AGENT_HOST_REMOTE_KEY: 'replacement-package-test-key' })).stdout, /without restarting sessions/);
  const daemon = JSON.parse(await readFile(join(state, 'daemon.json'), 'utf8'));
  if (windows) assert.ok(daemon.socket.startsWith('\\\\.\\pipe\\agent-host-'));
  await run(['stop']);
  await assert.rejects(readFile(join(state, 'daemon.json')), { code: 'ENOENT' });
  await waitFor(async () => {
    try { process.kill(daemon.pid, 0); return false; } catch { return true; }
  });
  await waitFor(async () => server.clients.size === 0);
  const stoppedLog = await diagnosticLog();
  assert.ok(stoppedLog.some(event => event.event === 'uplink_closed' && event.reason === 'client_closed'));
  const rawLog = await readFile(join(state, 'agent-host.log'), 'utf8');
  assert.ok(!rawLog.includes(connection.AGENT_HOST_REMOTE_KEY));
  assert.ok(!rawLog.includes('replacement-package-test-key'));
  assert.ok(!rawLog.includes('private peer text'));
  assert.match((await run(['start'])).stdout, /daemon started/);
  await waitFor(async () => /uplink: registered/.test((await run(['status'])).stdout));
  assert.equal(JSON.parse(await readFile(join(state, 'connection.json'), 'utf8')).remoteKey, 'replacement-package-test-key');
  const supervised = JSON.parse(await readFile(join(state, 'daemon.json'), 'utf8')).supervisor;
  if (process.env.AGENT_HOST_TEST_REQUIRE_SYSTEMD === '1') assert.equal(supervised, 'systemd');
  if (supervised === 'launchd' || supervised === 'systemd') {
    assert.match((await run(['autostart', 'status'])).stdout, /enabled/i);
    const crashed = JSON.parse(await readFile(join(state, 'daemon.json'), 'utf8'));
    process.kill(crashed.pid, 'SIGKILL');
    await waitFor(async () => {
      const restarted = JSON.parse(await readFile(join(state, 'daemon.json'), 'utf8').catch(() => 'null'));
      return restarted && restarted.pid !== crashed.pid && /uplink: registered/.test((await run(['status'])).stdout);
    });
    assert.equal(registrations.at(-1).installationId, registrations[0].installationId);
    assert.equal(JSON.parse(await readFile(join(state, 'connection.json'), 'utf8')).remoteKey, 'replacement-package-test-key');
    const exited = JSON.parse(await readFile(join(state, 'daemon.json'), 'utf8'));
    process.kill(exited.pid, 'SIGTERM');
    await waitFor(async () => {
      const restarted = JSON.parse(await readFile(join(state, 'daemon.json'), 'utf8').catch(() => 'null'));
      return restarted && restarted.pid !== exited.pid && /uplink: registered/.test((await run(['status'])).stdout);
    });
    await run(['stop']);
    await waitFor(async () => server.clients.size === 0);
    await assert.rejects(run(['status']), /not running/);
    assert.match((await run(['autostart', 'status'])).stdout, /enabled/i);
    await new Promise(resolve => setTimeout(resolve, 11000));
    await assert.rejects(run(['status']), /not running/);
    let serviceFile;
    if (supervised === 'launchd') {
      const launchAgents = join(home, 'Library/LaunchAgents');
      const installedJobs = (await readdir(launchAgents)).filter(name => name.endsWith('.plist'));
      assert.equal(installedJobs.length, 1);
      serviceFile = join(launchAgents, installedJobs[0]);
    } else {
      const name = `agent-remote-controller-${createHash('sha256').update(state).digest('hex').slice(0, 16)}.service`;
      serviceFile = join(env.XDG_CONFIG_HOME, 'systemd/user', name);
    }
    const metadata = await readFile(serviceFile, 'utf8');
    assert.ok(!metadata.includes(connection.AGENT_HOST_REMOTE_KEY));
    assert.ok(!metadata.includes('replacement-package-test-key'));
    // Load the persisted job directly, as login does, without running the CLI setup again.
    if (supervised === 'launchd') await exec('/bin/launchctl', ['bootstrap', `gui/${process.getuid()}`, serviceFile], { timeout: 15000 });
    else await exec('systemctl', ['--user', 'start', serviceFile.split('/').at(-1)], { env: { ...process.env, ...env }, timeout: 15000 });
    await waitFor(async () => /uplink: registered/.test((await run(['status'])).stdout));
    await run(['autostart', 'disable']);
    assert.match((await run(['autostart', 'status'])).stdout, /disabled/i);
    await assert.rejects(run(['status']), /not running/);
    await run(['start']);
    await waitFor(async () => /uplink: registered/.test((await run(['status'])).stdout));
    assert.match((await run(['autostart', 'status'])).stdout, /disabled/i);
    await run(['stop']);
    await run(['autostart', 'enable']);
    await waitFor(async () => /uplink: registered/.test((await run(['status'])).stdout));
    assert.match((await run(['autostart', 'status'])).stdout, /enabled/i);
  } else if (supervised === 'windows') {
    assert.match((await run(['autostart', 'status'])).stdout, /enabled.*installed/);
    await run(['stop']);
    await assert.rejects(run(['status']), /not running/);
    const startup = join(env.APPDATA, 'Microsoft/Windows/Start Menu/Programs/Startup');
    const launchers = (await readdir(startup)).filter(name => name.endsWith('.vbs'));
    assert.equal(launchers.length, 1);
    await exec('wscript.exe', ['//B', '//Nologo', join(startup, launchers[0])], { env, timeout: 10000, windowsHide: true });
    await waitFor(async () => /uplink: registered/.test((await run(['status'])).stdout));
    await run(['autostart', 'disable']);
    assert.match((await run(['autostart', 'status'])).stdout, /disabled.*not installed/);
    await assert.rejects(run(['status']), /not running/);
    await run(['start']);
    assert.match((await run(['status'])).stdout, /supervisor: manual/);
    await run(['autostart', 'enable']);
    assert.match((await run(['status'])).stdout, /supervisor: manual/);
    await run(['stop']); await run(['start']);
    assert.match((await run(['status'])).stdout, /supervisor: windows/);
  } else if (process.platform === 'linux') {
    assert.match((await run(['autostart', 'status'])).stdout, /systemd user manager unavailable/);
    await assert.rejects(run(['autostart', 'enable']), /systemd user manager is unavailable/);
    await run(['autostart', 'disable']);
    assert.match((await run(['status'])).stdout, /supervisor: manual/);
    await run(['stop']);
    await run(['start']);
    assert.match((await run(['autostart', 'status'])).stdout, /disabled/i);
  }
});

async function waitFor(check, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try { if (await check()) return; } catch (error) { lastError = error; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Packaged Agent Host did not reach the expected state.', { cause: lastError });
}
