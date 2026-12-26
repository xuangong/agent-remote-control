import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { macPorts } from './reinstall-mac.mjs';
import { replaceMac, source, target } from './mac-replacement.mjs';

const macTest = (name, fn) => test(name, {skip:process.platform === 'win32', timeout:5000}, fn);

function computer(t, { linux = false, unconfigured = false } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'arc-replacement-')));
  t.after(() => rmSync(home, {force:true, recursive:true}));
  const parent = join(home, '.agent-remote-control');
  const state = join(parent, 'agent-host');
  const root = join(parent, linux ? 'reinstall-linux-0.3.70' : 'reinstall-mac-0.3.70');
  const prefix = join(home, '.local/share/agent-remote-controller');
  const bin = join(home, '.local/bin');
  const cli = join(bin, 'agent-remote-controller');
  const agents = join(home, linux ? '.config/systemd/user' : 'Library/LaunchAgents');
  const label = 'org.agent-remote-control.' + createHash('sha256').update(state).digest('hex').slice(0, 16);
  const unit = 'agent-remote-controller-' + label.slice(-16) + '.service';
  const plist = join(agents, linux ? unit : label + '.plist');
  const publicKey = unconfigured ? undefined : generateKeyPairSync('ed25519').publicKey.export({format:'der', type:'spki'}).toString('base64');
  const serverUrl = 'https://relay.example';
  const events = [];
  const setup = { maintenance:{hostId:'host-old', phase:'open', generation:0, fenced:false, seats:[], ledger:[]},
    jobs:1, behavior:'normal', check:true, approval:true };
  const write = (path, value) => writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value), {mode:0o600});
  const folder = path => mkdirSync(path, {recursive:true, mode:0o700});
  function runtime(release) {
    folder(bin);
    const pkg = join(prefix, 'packages', release.replace(' ', '-'));
    const dist = join(pkg, 'node_modules/@orchardworks/agent-remote-controller/dist');
    folder(dist);
    write(join(dist,'launcher.js'),'fixture');
    write(cli, "# Managed by Agent Remote Controller install.sh.\nAGENT_HOST_STATE_DIR='" + state + "'\n" + "exec '/node' '" + dist + "/launcher.js' " + '"$@"');
  }
  function registered(old) {
    folder(agents); folder(state);
    if (linux) write(plist, [
      'ExecStart="/node" "' + readFileSync(cli,'utf8').split("'").at(-2) + '" "_serve"',
      'Environment="AGENT_HOST_STATE_DIR=' + state + '"', 'Environment="AGENT_HOST_SUPERVISOR=systemd"',
    ].join('\n'));
    else write(plist, { Label:label, EnvironmentVariables:{HOME:home,AGENT_HOST_STATE_DIR:state,AGENT_HOST_LAUNCHD:'1'},
      ProgramArguments:['/node',readFileSync(cli,'utf8').split("'").at(-2),'_serve'] });
    write(join(state,'daemon.json'), {pid:999999990, launcherPid:999999991, token:'fixture-daemon-secret'});
    write(join(state,'installation-id'), old ? 'old-installation' : 'new-installation');
    write(join(state,'connection.json'), { serverUrl, remoteKey:'fixture-device-secret', pairingPurpose:'host-only' });
    if (old && publicKey) write(join(state,'owner-public-key.spki'), publicKey);
  }
  runtime(source);
  registered(true);
  const host = () => {
    const old = existsSync(cli) && readFileSync(cli, 'utf8').includes('0.3.66');
    const [version, revision] = (old ? source : target).split(' ');
    return {id:old ? 'host-old' : 'host-new', online:true, controller:{version, revision}, access:'owner', update:{phase:'idle'}};
  };
  function run(file, args, options) {
    if (file === '/usr/bin/which') return args.at(-1) === 'codex' ? '/fixture/codex' : existsSync(cli) ? cli : '';
    if (file === '/usr/bin/systemctl') {
      assert.ok(linux && args.includes('--user'));
      if (setup.behavior === 'headless-no-manager') throw Error('no user manager');
      if (args.includes('show')) return 'MainPID=' + (setup.pid ?? 999999991) + '\nFragmentPath=' + plist + '\nDropInPaths=';
      assert.ok(args.includes('list-unit-files') || args.includes('list-units'));
      return (existsSync(plist) ? unit + ' enabled' : '') + (setup.jobs > 1 ? '\nagent-remote-controller-other.service enabled' : '');
    }
    if (file === '/usr/bin/plutil') return readFileSync(plist,'utf8');
    if (file === '/bin/launchctl') {
      assert.deepEqual(args, ['list']);
      return (existsSync(plist) ? '999999991 0 ' + label : '') + (setup.jobs > 1 ? '\n1234 0 org.agent-remote-control.other' : '');
    }
    if (file === '/usr/bin/curl') {
      assert.ok(args.at(-1).startsWith('https://github.com/xuangong/agent-remote-control/releases/download/controller-v0.3.70/'));
      events.push('download');
      write(args[args.indexOf('-o')+1], 'cached');
      return '';
    }
    if (file === '/bin/sh') {
      assert.equal(args[args.indexOf('--state-dir')+1], state);
      assert.equal(args[args.indexOf('--prefix')+1], prefix);
      assert.equal(args[args.indexOf('--bin-dir')+1], bin);
      if (args.includes('--verify-only')) {
        events.push('verify');
        assert.ok(setup.check, 'bad cache');
      } else {
        assert.ok(args.includes('--no-start'));
        assert.ok(!existsSync(state) && !existsSync(cli) && !existsSync(plist) && !existsSync(prefix));
        events.push('install');
        if (setup.behavior === 'power-loss') throw new Error('interrupted');
        runtime(target);
      }
      return '';
    }
    if (file === '/bin/bash') {
      if (unconfigured) assert.ok(options?.interactive, 'Must not request a signing key');
      if (!options?.interactive) {
        assert.equal(setup.behavior, 'recovery', 'Only recovery can request the original public key');
        return publicKey;
      }
      assert.deepEqual(args.slice(-2), [serverUrl, cli]);
      events.push('pair'); registered(false);
      if (setup.behavior === 'unknown') throw new Error('uncertain');
      return '';
    }
    assert.equal(file, cli);
    switch (args[0]) {
      case '--version': return host().controller.version + ' ' + host().controller.revision;
      case 'status': return 'Agent Host daemon is running (pid 999999990); uplink: registered; supervisor: ' + (linux ? 'systemd.' : 'launchd.');
      case 'autostart': return linux
        ? 'Agent Host autostart is enabled; installed; systemd job loaded; systemd user manager available; service enabled; unit: ' + plist + '.'
        : 'Agent Host autostart is enabled; installed; launchd job loaded; plist: ' + plist + '.';
      case 'host':
        if (args[1] === 'team-status') {
          assert.ok(options.trustProbe && !options.interactive);
          events.push('trust-probe');
          return JSON.stringify({error:{code:'forbidden', message:setup.trustError ?? 'No local owner public key configured on the Controller.'}});
        }
        return JSON.stringify({host:host()});
      case 'login': return JSON.stringify({signedIn:true, serverUrl});
      case 'api':
        assert.equal(args[1], 'GET');
        return JSON.stringify(args[2] === '/v1/remote/hosts' ? {hosts:[host()]} : setup.maintenance);
      case 'owner-key-check':
        assert.ok(publicKey, 'An unexpected trust file must not enable replacement');
        return JSON.stringify({configured:true, fingerprint:args[1]});
      case 'update':
        assert.ok(!unconfigured, 'Fresh pairing does not request an in-place update');
        assert.deepEqual(args.slice(1), ['--check', '--version', '0.3.70']);
        return JSON.stringify({current:'0.3.66', version:'0.3.70', available:setup.approval});
      case 'uninstall':
        assert.deepEqual(args.slice(1), ['--yes', '--prefix', prefix, '--bin-dir', bin]);
        events.push('uninstall');
        for (const path of [cli, prefix, state, plist]) rmSync(path, {recursive:true});
        if (setup.behavior === 'residual') folder(state);
        return 'The Relay recorded this computer as uninstalled.';
      default: assert.fail('Unexpected invocation');
    }
  }
  const createPorts = () => macPorts({home, linux, uid:process.getuid(), run, ask:(message, answer) => {
    events.push(answer);
    if (unconfigured && answer.startsWith('ERASE')) assert.match(message, /never configured/);
    if (setup.decline === answer) throw Error('declined');
    if (setup.behavior === 'changed-key' && answer === 'ERASE host-old') write(join(state,'owner-public-key.spki'), 'changed');
    if (answer === 'ERASE host-old' && setup.behavior === 'hold') setup.maintenance.fenced = true;
  }});
  let ports = createPorts();
  return { home, root, bin, cli, state, setup, get ports() { return ports; }, events,
    restart() { ports = createPorts(); }, invoke(mode) {
    const unlock = mode === 'check' ? undefined : ports.lock();
    try { return replaceMac(mode, ports); } finally { unlock?.(); }
  }};
}

macTest('default inspection leaves HOME unchanged, one job is replaced, no secrets enter the journal', t => {
  const f = computer(t);
  const files = readdirSync(f.home,{recursive:true});
  assert.equal(f.invoke('check').host, 'host-old');
  assert.deepEqual(readdirSync(f.home,{recursive:true}), files);
  assert.equal(f.invoke('apply').host, 'host-new');
  assert.deepEqual(f.events, ['download','download','verify','ERASE host-old','verify','uninstall','verify','install','pair']);
  const record = readFileSync(join(f.root,'progress.json'),'utf8');
  assert.doesNotMatch(record, /fixture-|old-installation|new-installation/);
  assert.equal(JSON.parse(record).phase, 'complete');
  assert.throws(() => f.invoke('apply'), /existing journal/);
});

macTest('a second writer, changed hold, pending operation, damaged release or blocked update preserves the original', t => {
  for (const option of [{jobs:2}, {behavior:'hold'}, {check:false}, {approval:false}, {pending:true}]) {
    const f = computer(t);
    Object.assign(f.setup, option);
    if (option.pending) f.setup.maintenance.pendingUpdate = {version:'0.3.67'};
    assert.throws(() => f.invoke('apply'));
    assert.equal(f.events.includes('uninstall'), false);
    assert.ok(existsSync(f.cli));
    assert.ok(existsSync(join(f.state,'connection.json')));
  }
});

macTest('an interrupted install resumes from the same paths without another uninstall', t => {
  const f = computer(t);
  f.setup.behavior = 'power-loss';
  assert.throws(() => f.invoke('apply'), /interrupted/);
  assert.equal(f.invoke('check').phase,'installing');
  f.setup.behavior = 'recovery';
  f.restart();
  assert.equal(f.invoke('resume').host,'host-new');
  assert.equal(f.events.filter(x => x === 'uninstall').length,1);
});

macTest('residual state and an uncertain pairing cannot trigger blind retries', t => {
  const f = computer(t);
  f.setup.behavior = 'residual';
  assert.throws(() => f.invoke('apply'), /Partial removal/);
  assert.throws(() => f.invoke('resume'), /Partial removal/);
  assert.ok(!f.events.includes('install'));
  const g = computer(t);
  g.setup.behavior = 'unknown';
  assert.throws(() => g.invoke('apply'), /uncertain/);
  assert.equal(g.invoke('resume').host,'host-new');
  assert.equal(g.events.filter(x => x === 'pair').length,1);
});

macTest('concurrent attempts, linked commands and damaged recovery records stop', t => {
  const f = computer(t);
  const unlock = f.ports.lock();
  assert.throws(() => f.invoke('apply'), /EEXIST/);
  unlock();
  writeFileSync(join(f.root,'progress.json'),'{');
  assert.throws(() => f.invoke('apply'), SyntaxError);
  const g = computer(t);
  rmSync(g.cli);
  symlinkSync(join(g.state,'installation-id'),g.cli);
  assert.throws(() => g.invoke('apply'), /Unsafe/);
  assert.ok(!g.events.includes('uninstall'));
});

macTest('retirement preserves both original bindings with one removal confirmation', t => {
  const installation = createHash('sha256').update(JSON.stringify(['old-installation'])).digest('hex');
  const operation = (id, requestedAt) => ({ id, requestedAt });
  const seat = { creation:'ready', activity:'idle', held:false, waiting:false, background:0,
    runningRoutines:[], routineReceipts:[], routineReviews:[], unresolved:[] };
  for (const variation of ['normal','unconfigured','busy','unknown','missing','mismatch','hold','unsettled']) {
    const f = computer(t, { unconfigured:variation === 'unconfigured' });
    const revision = source.split(' ')[1];
    const view = Object.assign(f.setup.maintenance, { generation:6, revision, seats:[structuredClone(seat)],
      completedUpdate:{ installation, version:'0.3.66', revision, operation:operation('previous-install',1) },
      pendingUpdate:{ installation, version:'0.3.67', revision:'51c093529481d750064ed492051c4589663a3739', operation:operation('unknown-request',3) } });
    if (variation === 'busy') view.seats[0].activity = 'busy';
    if (variation === 'unknown') view.generation++;
    if (variation === 'mismatch') view.pendingUpdate.installation = '0'.repeat(64);
    if (variation === 'hold') view.seats[0].held = true;
    if (variation === 'unsettled') view.seats[0].unresolved.push('message');
    if (variation !== 'missing') {
      const updates = join(f.state,'controller-updates');
      mkdirSync(updates,{mode:0o700});
      writeFileSync(join(updates,'status.json'),JSON.stringify({phase:'succeeded', version:'0.3.66', operationId:'previous-install', updatedAt:2}));
    }
    const before = structuredClone(view);
    if (variation === 'normal' || variation === 'unconfigured') {
      assert.equal(f.invoke('apply').host,'host-new');
      assert.deepEqual(f.events.filter(e => /ERASE|uninstall|^pair$/.test(e)),
        ['ERASE host-old','uninstall','pair']);
    } else {
      assert.throws(() => f.invoke('apply'));
      assert.ok(!f.events.includes('uninstall'));
    }
    assert.deepEqual(view,before);
  }
});

macTest('an owner who never configured local signing can resume after offline installation without a key', t => {
  const f = computer(t, { unconfigured:true });
  const prepare = f.ports.confirmPair;
  f.ports.confirmPair = () => { throw Error('declined'); };
  assert.throws(() => f.invoke('apply'), /declined/);
  assert.equal(f.invoke('check').phase, 'installed');
  assert.deepEqual(f.events.filter(e => e.startsWith('ERASE')), ['ERASE host-old']);
  assert.equal(f.events.filter(e => e === 'trust-probe').length, 2);
  f.ports.confirmPair = prepare;
  assert.equal(f.invoke('resume').host, 'host-new');
  assert.equal(f.events.filter(e => e === 'uninstall').length, 1);
  assert.ok(!existsSync(join(f.state, 'owner-public-key.spki')));
});

macTest('missing consent or ambiguous signing history leaves the old Host intact', t => {
  for (const option of [
    { decline:'ERASE host-old' },
    { trustError:'Local owner approval requires an interactive terminal.' }, { trustError:'Unavailable' },
    { behavior:'changed-key' },
  ]) {
    const f = computer(t, { unconfigured:true });
    Object.assign(f.setup,option);
    assert.throws(() => f.invoke('apply'));
    assert.ok(!f.events.includes('uninstall'));
    assert.ok(!existsSync(join(f.root,'progress.json')));
    assert.equal(readFileSync(join(f.state,'installation-id'),'utf8'),'old-installation');
  }
});

macTest('systemd replacement uses the same release, paths, journal and one-shot enrollment', t => {
  const f = computer(t, { linux:true });
  assert.equal(f.invoke('check').host, 'host-old');
  assert.ok(!existsSync(f.root));
  f.setup.behavior = 'unknown';
  assert.throws(() => f.invoke('apply'), /uncertain/);
  assert.equal(f.invoke('check').phase, 'pairing');
  const result = f.invoke('resume');
  assert.equal(result.host, 'host-new');
  assert.match(result.unit, /\.config\/systemd\/user\/agent-remote-controller-[a-f0-9]{16}\.service$/);
  assert.deepEqual(f.events, ['download','download','verify','ERASE host-old','verify','uninstall','verify','install','pair']);
  assert.doesNotMatch(readFileSync(join(f.root,'progress.json'),'utf8'), /fixture-|old-installation|new-installation/);
});

macTest('missing user systemd, another service or a different active launcher prevents removal', t => {
  for (const setup of [{behavior:'headless-no-manager'}, {jobs:2}, {pid:123}]) {
    const f = computer(t, { linux:true });
    Object.assign(f.setup, setup);
    assert.throws(() => f.invoke('apply'), /user manager|user service|expected launcher/);
    assert.ok(!f.events.includes('uninstall'));
  }
});
