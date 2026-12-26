// Run from a reviewed checkout in the login user's independent terminal.
import { linuxJobs } from './reinstall-linux.mjs';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkMaintenance, replaceMac, requireCheck as check, source, target } from './mac-replacement.mjs';

const installer = fileURLToPath(new URL('../../install.sh', import.meta.url));
const manifest = '31e1ed7d48f44c3f82c7052fc404d9d9374eff9f03bba313f54958ee41404921';
const noKey = 'no-local-owner-key';
const asset = 'orchardworks-agent-remote-controller-0.3.70.tgz';
const sha = value => createHash('sha256').update(value).digest('hex');
const stat = path => lstatSync(path, { throwIfNoEntry: false });
const text = path => readFileSync(path, 'utf8').trim();
const json = path => JSON.parse(text(path));
const id = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function durable(path, data) {
  const temp = path + '.' + randomUUID();
  const fd = openSync(temp, 'wx', 0o600);
  try { writeFileSync(fd, data); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp, path);
  const folder = openSync(dirname(path), 'r');
  try { fsyncSync(folder); } finally { closeSync(folder); }
}

// No inherited CLI credentials, session routing, runtime overrides or npm hooks.
function terminal(home, username) {
  const env = { HOME: home, USER: username, LOGNAME: username, LC_ALL: 'C',
    PATH: [...new Set([dirname(process.execPath), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin', join(home, '.local/bin')])].join(':') };
  if (process.platform === 'linux') env.XDG_RUNTIME_DIR = process.env.XDG_RUNTIME_DIR;
  return (file, args, { timeout = 60000, interactive = false, missing = false, trustProbe = false } = {}) => {
    const r = spawnSync(file, args, { cwd: home, env, timeout, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
      stdio: interactive ? 'inherit' : ['ignore', 'pipe', 'pipe'] });
    if (file === '/usr/bin/which' && missing) {
      const paths = [...new Set((process.env.PATH ?? '').split(':'))];
      check(paths.every(path => path.startsWith('/')), 'Use an absolute shell PATH.');
      for (const path of paths) {
        const candidate = join(path, 'agent-remote-controller');
        check(!stat(candidate) || candidate === join(home, '.local/bin/agent-remote-controller'), 'Another Controller on the shell PATH.');
      }
    }
    if (trustProbe) {
      check(!r.error && r.status === 1, 'Cannot establish the local signing configuration.');
      return r.stdout.trim();
    }
    if (missing && r.status === 1 && !r.stdout?.trim()) return "";
    check(!r.error && r.status === 0, 'Command failed or interrupted: ' + file + '. Inspect the journal and local status.');
    return r.stdout?.trim();
  };
}

function confirm(message, answer) {
  console.log(message);
  console.log('Type ' + answer + ' to continue.');
  const result = spawnSync('/bin/bash', ['-c', 'IFS= read -r line && [[ "$line" == "$1" ]]', 'confirm', answer],
    { stdio: 'inherit', env: {}, timeout: 120000 });
  check(result.status === 0, 'Cancelled or timed out.');
}

// Same first-start interface as install.sh. The one-time key never enters Node, argv or the journal.
const enroll = `
set +x
set -eu
IFS= read -r -s -p 'Fresh Host-only pairing key (hidden): ' key
printf '\\n'
[[ "$key" =~ ^arc_[a-zA-Z0-9_-]{43}$ ]] || exit 1
export AGENT_HOST_SERVER="$1" AGENT_HOST_REMOTE_KEY="$key" AGENT_HOST_PROVIDERS=codex
unset key
exec "$2" start
`;

export function macPorts({ home, uid, run, ask = confirm, linux = false }) {
  const parent = join(home, '.agent-remote-control');
  const state = join(parent, 'agent-host');
  const root = join(parent, linux ? 'reinstall-linux-0.3.70' : 'reinstall-mac-0.3.70');
  const ledger = join(root, 'progress.json');
  const lock = join(root, 'active');
  const prefix = join(home, '.local/share/agent-remote-controller');
  const bin = join(home, '.local/bin');
  const command = join(bin, 'agent-remote-controller');
  const label = 'org.agent-remote-control.' + sha(state).slice(0, 16);
  const agents = join(home, linux ? '.config/systemd/user' : 'Library/LaunchAgents');
  const service = join(agents, linux ? 'agent-remote-controller-' + sha(state).slice(0, 16) + '.service' : label + '.plist');
  const ownerKey = join(state, 'owner-public-key.spki');
  const paths = ['--prefix', prefix, '--bin-dir', bin, '--state-dir', state];
  const cached = [installer, '--release-dir', root, '--version', '0.3.70', '--manifest-sha256', manifest, ...paths];
  const cli = (...args) => run(command, args);
  const info = (...args) => JSON.parse(cli(...args));
  const checkPath = (path, directory = false) => {
    const s = stat(path);
    check(s && (directory ? s.isDirectory() : s.isFile() && s.nlink === 1) && s.uid === uid
      && !(s.mode & 0o022) && realpathSync(path) === path, 'Unsafe or missing path: ' + path);
  };
  function layout() {
    for (const path of [home, parent, join(home, '.local'), bin, join(home, '.local/share'), agents]) checkPath(path, true);
    for (const path of [state, prefix, root]) if (stat(path)) checkPath(path, true);
    if (stat(root)) check(!(stat(root).mode & 0o077), 'The recovery directory must be private.');
    for (const name of readdirSync(join(home, '.local'))) {
      const other = join(home, '.local', name);
      if (other === bin || !stat(other)?.isDirectory()) continue;
      check(!stat(join(other, 'bin/agent-remote-controller'))
        && !stat(join(other, 'share/agent-remote-controller/packages')), 'Another Controller directory exists.');
    }
    check(!stat(join(home, '.local/arc-homelab-070')), 'An alternate installation path still exists.');
    check(!stat(command + '.installing'), 'An unfinished command exists.');
    const found = run('/usr/bin/which', ['-a', 'agent-remote-controller'], { missing: true });
    check(found === (stat(command) ? command : ''), 'Unexpected Controller command on PATH.');
  }
  function macJobs(expected) {
    const files = readdirSync(agents).filter(name => name.startsWith('org.agent-remote-control.'));
    const entries = run('/bin/launchctl', ['list']).split('\n').map(row => row.trim().split(/\s+/))
      .filter(row => row.at(-1)?.startsWith('org.agent-remote-control.'));
    if (!expected) {
      check(!files.length && !entries.length, 'A login job still exists.');
      return;
    }
    checkPath(service);
    const config = JSON.parse(run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', service]));
    const args = config.ProgramArguments;
    check(config.Label === label && config.EnvironmentVariables?.AGENT_HOST_STATE_DIR === state
      && config.EnvironmentVariables.HOME === home && config.EnvironmentVariables.AGENT_HOST_LAUNCHD === '1'
      && args?.length === 3 && args[2] === '_serve' && args[1].startsWith(prefix + '/packages/')
      && text(command).endsWith("exec '" + args[0] + "' '" + args[1] + "' " + '"$@"'), 'Unexpected launch agent configuration.');
    check(files.length === 1 && files[0] === label + '.plist' && entries.length === 1 && entries[0][2] === label,
      'Expected exactly one matching login job.');
    check(cli('autostart', 'status') === 'Agent Host autostart is enabled; installed; launchd job loaded; plist: ' + service + '.', 'Unexpected startup status.');
    return Number(entries[0][0]);
  }
  function jobs(expected) {
    const mainPid = linux ? linuxJobs({ home, state, command, service, run, checkPath, cli }, expected) : macJobs(expected);
    if (!expected) return;
    const match = /^Agent Host daemon is running \(pid (\d+)\); uplink: registered; supervisor: (launchd|systemd)\.$/.exec(cli('status'));
    checkPath(join(state, 'daemon.json'));
    const { pid, launcherPid } = json(join(state, 'daemon.json'));
    check(match && Number(match[1]) === pid && launcherPid === mainPid && match[2] === (linux ? 'systemd' : 'launchd')
      && [pid, launcherPid].every(n => Number.isSafeInteger(n) && n > 1), 'Daemon not registered under the expected launcher.');
    return { pid, launcherPid };
  }
  function version(expected) {
    checkPath(command);
    checkPath(prefix, true);
    checkPath(join(prefix, 'packages'), true);
    const wrapper = text(command);
    const packages = readdirSync(join(prefix, 'packages'));
    check(wrapper.includes('# Managed by Agent Remote Controller install.sh.') && wrapper.includes("AGENT_HOST_STATE_DIR='" + state + "'")
      && packages.length === 1 && wrapper.includes(join(prefix, 'packages', packages[0]) + '/node_modules/@orchardworks/agent-remote-controller/dist/launcher.js'),
    'Unexpected wrapper, state or package directory.');
    checkPath(join(prefix, 'packages', packages[0]), true);
    checkPath(join(prefix, 'packages', packages[0], 'node_modules/@orchardworks/agent-remote-controller/dist/launcher.js'));
    check(cli('--version') === expected, 'Unexpected Controller release.');
    if (expected === target) check(packages[0] === target.replace(' ', '-'), 'Unexpected target package.');
    return sha(wrapper);
  }
  function owner(fingerprint) {
    if (fingerprint === noKey) {
      check(!stat(ownerKey), 'The local owner configuration changed. Stop for independent review.');
      return;
    }
    checkPath(ownerKey);
    const value = info('owner-key-check', fingerprint);
    check(value.configured === true && value.fingerprint === fingerprint, 'Owner trust does not match.');
  }
  function connection() {
    checkPath(join(state, 'connection.json'));
    const { serverUrl, pairingPurpose } = json(join(state, 'connection.json'));
    check(pairingPurpose === 'host-only' && new URL(serverUrl).origin === serverUrl && serverUrl.startsWith('https://'),
      'Expected a Host-only HTTPS registration.');
    return serverUrl;
  }
  function local(expected) {
    const { host } = info('host', 'read');
    check(id(host?.id) && host.online === true && host.controller?.version + ' ' + host.controller?.revision === expected
      && ['idle', 'succeeded'].includes(host.update?.phase), 'Unknown registration, release or update in progress.');
    return host.id;
  }
  function installation() {
    const file = join(state, 'installation-id');
    checkPath(file);
    const value = text(file);
    check(id(value), 'Missing installation identity.');
    return sha(JSON.stringify([value]));
  }
  // Retain only the verified public trust anchor in memory across local removal.
  let publicSpki;
  function inspect() {
    layout();
    const wrapper = version(source);
    const processes = jobs(true);
    const host = local(source);
    const server = connection();
    const login = info('login', 'status');
    check(login.signedIn === true && login.serverUrl === server, 'An existing CLI owner login on this Relay is required for the maintenance GET.');
    const hosts = info('api', 'GET', '/v1/remote/hosts').hosts.filter(h => h.id === host);
    check(hosts.length === 1 && hosts[0].online === true && hosts[0].access === 'owner'
      && hosts[0].controller?.version + ' ' + hosts[0].controller?.revision === source, 'Missing matching Relay owner registration.');
    const installedId = installation();
    const inventory = () => info('api', 'GET', '/v1/remote/teams/maintenance/' + host);
    checkMaintenance(host, inventory(), installedId);
    let fingerprint = noKey;
    if (stat(ownerKey)) {
      checkPath(ownerKey);
      publicSpki = text(ownerKey);
      fingerprint = sha(Buffer.from(publicSpki, 'base64'));
      owner(fingerprint);
      const update = info('update', '--check', '--version', '0.3.70');
      check(!update.blocked && update.available === true && update.version === '0.3.70' && update.current === '0.3.66',
        'The running Controller blocks this release. Resolve the original restriction first.');
    } else {
      // The .66 daemon can still have a pinned key after a file disappears.
      // A challenge or any ambiguous response vetoes retirement. No signature is supplied.
      const { error } = JSON.parse(run(command, ['host', 'team-status'], { trustProbe: true }));
      check(error?.code === 'forbidden' && error.message === 'No local owner public key configured on the Controller.',
        'The running Controller may still trust an owner key. Stop for independent review.');
    }
    run('/usr/bin/which', ['codex']);
    const updates = join(state, 'controller-updates');
    let receipt;
    if (stat(updates)) {
      checkPath(updates, true);
      check(!stat(join(updates, 'reinstall.json')), 'An activation is pending.');
      const status = join(updates, 'status.json');
      if (stat(status)) {
        checkPath(status);
        receipt = json(status);
        check(receipt.phase === 'succeeded' && receipt.version === '0.3.66', 'Unresolved local update state.');
      }
    }
    const view = inventory();
    const seats = checkMaintenance(host, view, installedId);
    if (view.generation === 6) {
      check(receipt?.operationId === view.completedUpdate.operation.id && Number.isSafeInteger(receipt?.updatedAt)
        && receipt.updatedAt > 0, 'Missing matching local .66 success receipt. Preserve the original installation.');
    }
    owner(fingerprint);
    return { host, server, fingerprint, installation: installedId, wrapper, ...processes,
      generation: view.generation, seats, inventory: sha(JSON.stringify(view)) };
  }
  const alive = pid => {
    try { process.kill(pid, 0); return true; }
    catch (error) { if (error.code === 'ESRCH') return false; throw error; }
  };
  function stopped(record) {
    layout();
    jobs(false);
    check(!alive(record.pid) && !alive(record.launcherPid), 'The original processes have not exited or a PID has been reused.');
  }
  function empty(record) {
    stopped(record);
    check(!stat(command) && !stat(state) && (!stat(prefix) || !readdirSync(prefix).length), 'Partial removal or installation. Preserve it for inspection.');
  }
  function installed(record) {
    stopped(record);
    version(target);
    check(!stat(state) || readdirSync(state).every(name => name === 'owner-public-key.spki'),
      'Unexpected state before enrollment. Do not pair again.');
    check(!stat(join(prefix, 'native')) && readdirSync(prefix).length === 1, 'Unexpected runtime contents.');
  }
  function read() {
    layout();
    if (!stat(ledger)) return;
    checkPath(ledger);
    const value = json(ledger);
    check(value?.target === target && value.home === home && id(value.host) && digest(value.installation) && (digest(value.fingerprint) || value.fingerprint === noKey)
      && digest(value.inventory) && [0, 6].includes(value.generation) && digest(value.wrapper) && [value.pid, value.launcherPid].every(n => Number.isSafeInteger(n) && n > 1)
      && value.server.startsWith('https://') && new URL(value.server).origin === value.server, 'Journal mismatch. Stop for review.');
    return value;
  }
  function verify() {
    layout();
    check(sha(readFileSync(installer)) === '6ee2c7075ac1d05c6b71aa35c034ff6ac5324dfb1e5a84a44f940afa29f35bea', 'Installer changed since review.');
    for (const name of ['controller-release.json', asset]) checkPath(join(root, name));
    run('/bin/sh', [...cached, '--verify-only']);
  }
  return {
    inspect, read, verify, empty, installed,
    lock() {
      layout();
      if (!stat(root)) mkdirSync(root, { mode: 0o700 });
      layout();
      mkdirSync(lock, { mode: 0o700 });
      return () => rmdirSync(lock);
    },
    review(record) {
      const observation = { phase: record.phase, generation: record.generation, inventory: record.inventory, host: record.host, server: record.server, target,
        command: !!stat(command), runtime: !!stat(prefix), state: !!stat(state), ...(linux ? { unit: !!stat(service) } : { plist: !!stat(service) }), active: !!stat(lock) };
      console.log(JSON.stringify(observation));
      return observation;
    },
    save(record) { durable(ledger, JSON.stringify({ ...record, home, target }) + '\n'); },
    cache() {
      for (const file of ['controller-release.json', asset]) {
        const tmp = join(root, randomUUID());
        run('/usr/bin/curl', ['-q', '--fail', '--silent', '--show-error', '--location', '--proto', '=https', '--proto-redir', '=https',
          '--connect-timeout', '15', '--max-time', '120', '-o', tmp,
          'https://github.com/xuangong/agent-remote-control/releases/download/controller-v0.3.70/' + file], { timeout: 135000 });
        renameSync(tmp, join(root, file));
      }
    },
    confirmLoss(record) {
      console.log('Verified release', target, 'for', command, 'and', state);
      console.log('Relay:', record.server, 'Host:', record.host, 'installation digest:', record.installation, 'local owner trust:', record.fingerprint);
      const notices = [
        'Check the Host, recovery access and exclusive control through pairing. Stop for active maintenance, Team work or competing writers.',
        'Full uninstall permanently deletes local identity, credentials, Controller history, settings, managed skills and private runtime. Unsaved work may be lost. There is no rollback.',
        'A new Host needs a fresh Host-only Pair key. For the same Computers entry, check official replacement support before uninstalling.',
      ];
      if (record.fingerprint === noKey) {
        notices.push('Continue only if local signing was never configured and no signed Team review is required.');
      } else {
        notices.push('The verified owner public key will be retained on this computer.');
      }
      if (record.generation === 6) {
        console.log('Original maintenance inventory SHA-256:', record.inventory);
        notices.push('Keep the .67 outcome unknown. Verify dispatch has stopped, reconcile both ledgers, retain original evidence externally and account for all work. Do not transfer roles or reuse shared sessions.');
      }
      if (record.seats.queued || record.seats.retained) console.log('Preserve all original queued and historical records:', record.seats);
      ask(notices.join('\n'), 'ERASE ' + record.host);
    },
    confirmRecovery(record) {
      ask('Review the old Relay record, complete removal, absence of other writers, no maintenance window, exclusive control and recovery access. This will never repeat uninstall.', 'RESUME ' + record.host);
    },
    uninstall() {
      const result = cli('uninstall', '--yes', '--prefix', prefix, '--bin-dir', bin);
      check(result.includes('The Relay recorded this computer as uninstalled.') && !/^(Warning|Failed):/m.test(result),
        'Uninstall outcome uncertain. Review the original Host and local files before recovery.');
    },
    commandExists() { return !!stat(command); },
    install() { run('/bin/sh', [...cached, '--no-start'], { timeout: 180000 }); },
    confirmPair(record) {
      console.log('Offline install verified. Original local owner trust:', record.fingerprint);
      if (record.fingerprint !== noKey && !stat(ownerKey)) {
        if (!publicSpki) console.log('Recovery requires the original reviewed public Ed25519 SPKI in base64. Never enter a private key.');
        const line = publicSpki ?? run('/bin/bash', ['-c', 'IFS= read -r -p "Enter the reviewed public Ed25519 SPKI only: " public </dev/tty; printf "%s" "$public"']);
        check(/^MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=$/.test(line) && sha(Buffer.from(line, 'base64')) === record.fingerprint,
          'Owner public key does not match.');
        if (!stat(state)) mkdirSync(state, { mode: 0o700 });
        checkPath(state, true);
        writeFileSync(ownerKey, line + '\n', { mode: 0o600, flag: 'wx' });
      }
      owner(record.fingerprint);
      if (record.generation === 6) {
        console.log('Original inventory SHA-256:', record.inventory);
        console.log('Independently verify the old Host is marked uninstalled, the pin, generation, both operation bindings, queues and receipts are preserved, and the new identity will stay separate from all previous work. Stop on uncertainty.');
      }
      console.log('Check the old Host is uninstalled, exclusive control still holds and no maintenance is active. Sign in to ' + record.server +
        ' and use a fresh Host-only invitation for this computer. To keep the original Computers entry, use only the official replacement invitation for ' + record.host + '. Stop if unavailable.');
    },
    pair(record) {
      owner(record.fingerprint);
      run('/bin/bash', ['-c', enroll, 'pair', record.server, command], { timeout: 180000, interactive: true });
    },
    registered(record) {
      layout();
      version(target);
      owner(record.fingerprint);
      for (let attempt = 0; attempt < 30; attempt++) {
        if (cli('status').includes('uplink: registered')) break;
        run('/bin/sleep', ['1']);
      }
      jobs(true);
      const host = local(target);
      check(connection() === record.server && host !== record.host && installation() !== record.installation,
        'Expected a newly registered Host on the original Relay.');
      return { host, version: target, ...(linux ? { unit: service } : { plist: service }) };
    },
  };
}

function main(args) {
  const mode = args.length === 0 ? 'check' : args.length === 1 && ['--apply', '--resume'].includes(args[0]) ? args[0].slice(2) : undefined;
  check(mode, 'Usage: node scripts/controller/reinstall-mac.mjs [--apply|--resume]');
  const { homedir: home, uid, username } = userInfo();
  const linux = process.platform === 'linux';
  check((linux || process.platform === 'darwin') && uid > 0 && process.env.HOME === home && !/['\r\n]/.test(home)
    && Number(process.versions.node.split('.')[0]) >= 22, 'Run with Node 22+ as the macOS or Linux login user.');
  if (linux) {
    check(process.env.XDG_RUNTIME_DIR && (!process.env.XDG_CONFIG_HOME || process.env.XDG_CONFIG_HOME === join(home, '.config')),
      'Use a Linux login session with systemctl --user and the default configuration directory.');
  } else {
    check(!process.env.SSH_CONNECTION && !process.env.SSH_TTY, 'Use the Mac console.');
  }
  check(!['AGENT_REMOTE_SESSION_TOKEN', 'AGENT_REMOTE_SESSION_SOCKET', 'AGENT_HOST_STATE_DIR',
    'CODEX_THREAD_ID', 'AGENT_CONTROLLER_BIN_DIR', 'AGENT_CONTROLLER_INSTALL_DIR'].some(k => k in process.env),
    'Use the default installation outside managed sessions.');
  process.umask(0o077);
  const run = terminal(home, username);
  const ports = macPorts({ home, uid, run, linux });
  if (mode === 'check') {
    console.log('Read-only review:', replaceMac(mode, ports));
    return;
  }
  check(process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY, 'Run in an independent interactive terminal.');
  if (!linux) check(process.env.TERM_PROGRAM === 'Apple_Terminal'
    && stat('/dev/console')?.uid === uid, 'Run directly in Terminal.app at the Mac console.');
  const unlock = ports.lock();
  try {
    console.log('Verified:', replaceMac(mode, ports));
    console.log('Keep external controls until an independent owner confirms the new Host, old uninstall mark and unchanged old records.');
  }
  finally { unlock(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    console.error('STOP.', error instanceof SyntaxError ? 'Unreadable data.' : error.message);
    console.error('Preserve the installation and recovery directory. Review without arguments. Do not repeat a removal or reuse an invitation.');
    process.exitCode = 1;
  }
}
