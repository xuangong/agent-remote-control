import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { checkGuestProof } from './linux-guest-proof.mjs';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import {
  ALLOWED_READONLY_COMMANDS,
  collectStageSnapshot,
  evaluateAcceptance,
  verifyGuestAcceptance,
  unitNameForStateDir,
} from './linux-guest-acceptance.mjs';

const CLI_PATH = resolve(import.meta.dirname, '..', 'linux-guest-restart-acceptance.mjs');

function makeOwnerKey() {
  const { publicKey } = generateKeyPairSync('ed25519');
  const der = publicKey.export({ type: 'spki', format: 'der' });
  const spki = der.toString('base64');
  const fingerprint = createHash('sha256').update(der).digest('hex');
  return { spki, fingerprint };
}

function makeFakeGuestPorts({
  home = '/home/arc-guest',
  username = 'arc-guest',
  stateDir = '/home/arc-guest/.agent-remote-control/agent-host',
  bootId = 'boot-1111-aaaa-2222',
  mainPid = 4102,
  linger = 'yes',
  userState = 'active',
  sessions = '3 1001 arc-guest seat0 tty1 active',
  spki,
  ownerKeyMode = 0o600,
  ownerKeyIsFile = true,
  daemonMode = 0o600,
  daemonPid = mainPid,
  serviceEnabled = 'enabled',
  serviceActive = 'active',
  managerRunning = 'running',
  showEnvCode = 0,
  unitExtra = '',
  autostartEnabled = true,
  now = 1797840000000,
} = {}) {
  const unitName = unitNameForStateDir(stateDir);
  const unitPath = `${home}/.config/systemd/user/${unitName}`;
  const ownerKeyPath = `${stateDir}/owner-public-key.spki`;
  const autostartPath = `${stateDir}/autostart.json`;
  const daemonPath = `${stateDir}/daemon.json`;

  const unitContent = [
    '[Unit]',
    'Description=Agent Remote Controller',
    '[Service]',
    'Type=simple',
    `Environment="AGENT_HOST_STATE_DIR=${stateDir}"`,
    'Environment="AGENT_HOST_SUPERVISOR=systemd"',
    unitExtra,
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');

  const files = new Map([
    ['/proc/sys/kernel/random/boot_id', { content: `${bootId}\n`, mode: 0o444, isFile: true }],
    [unitPath, { content: unitContent, mode: 0o600, isFile: true }],
    [ownerKeyPath, { content: `${spki}\n`, mode: ownerKeyMode, isFile: ownerKeyIsFile }],
    [autostartPath, { content: JSON.stringify({ enabled: autostartEnabled }), mode: 0o600, isFile: true }],
    [daemonPath, { content: JSON.stringify({ pid: daemonPid, socket: `${stateDir}/daemon.sock` }), mode: daemonMode, isFile: true }],
  ]);

  const invocations = [];
  const ports = {
    platform: 'linux',
    home,
    username,
    configHome: `${home}/.config`,
    now: () => now,
    async run(binary, args) {
      invocations.push([binary, ...args].join(' '));
      if (binary === 'systemd-detect-virt') return { code: 0, stdout: 'kvm\n', stderr: '' };
      if (binary === 'systemctl' && args[0] === '--user') {
        const sub = args[1];
        if (sub === 'show-environment') return { code: showEnvCode, stdout: 'HOME=' + home + '\n', stderr: '' };
        if (sub === 'is-system-running') return { code: managerRunning === 'running' ? 0 : 1, stdout: `${managerRunning}\n`, stderr: '' };
        if (sub === 'is-enabled') return { code: serviceEnabled === 'enabled' ? 0 : 1, stdout: `${serviceEnabled}\n`, stderr: '' };
        if (sub === 'is-active') return { code: serviceActive === 'active' ? 0 : 3, stdout: `${serviceActive}\n`, stderr: '' };
        if (sub === 'show') {
          return {
            code: 0,
            stdout: [
              'LoadState=loaded',
              `ActiveState=${serviceActive}`,
              `SubState=${serviceActive === 'active' ? 'running' : 'dead'}`,
              `UnitFileState=${serviceEnabled}`,
              `MainPID=${mainPid}`,
            ].join('\n') + '\n',
            stderr: '',
          };
        }
      }
      if (binary === 'loginctl' && args[0] === 'show-user') {
        return {
          code: 0,
          stdout: [
            `Name=${username}`,
            `Linger=${linger}`,
            `State=${userState}`,
            `Sessions=${sessions ? '3' : ''}`,
          ].join('\n') + '\n',
          stderr: '',
        };
      }
      if (binary === 'loginctl' && args[0] === 'list-sessions') {
        return { code: 0, stdout: sessions ? `${sessions}\n` : '', stderr: '' };
      }
      throw new Error(`Unexpected command invocation: ${binary} ${args.join(' ')}`);
    },
    async lstat(filePath) {
      const entry = files.get(filePath);
      if (!entry) {
        const error = new Error(`ENOENT: ${filePath}`);
        error.code = 'ENOENT';
        throw error;
      }
      return {
        mode: entry.mode,
        size: Buffer.byteLength(entry.content),
        isFile: () => entry.isFile,
      };
    },
    async readFile(filePath) {
      const entry = files.get(filePath);
      if (!entry) {
        const error = new Error(`ENOENT: ${filePath}`);
        error.code = 'ENOENT';
        throw error;
      }
      return entry.content;
    },
  };
  return { ports, invocations, unitName, stateDir };
}

async function buildThreeStageFixture({ synthetic = true, overrides = {} } = {}) {
  const key = makeOwnerKey();
  const guestId = 'guest-vm-disposable-01';
  const preSpec = makeFakeGuestPorts({ spki: key.spki, bootId: 'boot-pre-11111111', mainPid: 2100, now: 1797840001000, ...overrides.pre });
  const loginSpec = makeFakeGuestPorts({ spki: key.spki, bootId: 'boot-pre-11111111', mainPid: 2100, now: 1797840002000, ...overrides.login });
  const postSpec = makeFakeGuestPorts({ spki: key.spki, bootId: 'boot-post-22222222', mainPid: 3200, now: 1797840060000, ...overrides.post });

  const pre = await collectStageSnapshot({ stage: 'pre-reboot', guestId, stateDir: preSpec.stateDir, synthetic }, preSpec.ports);
  const postLogin = await collectStageSnapshot({ stage: 'post-login', guestId, stateDir: loginSpec.stateDir, synthetic }, loginSpec.ports);
  const postReboot = await collectStageSnapshot({ stage: 'post-reboot', guestId, stateDir: postSpec.stateDir, synthetic }, postSpec.ports);

  return {
    key,
    snapshots: { 'pre-reboot': pre, 'post-login': postLogin, 'post-reboot': postReboot },
    invocations: [...preSpec.invocations, ...loginSpec.invocations, ...postSpec.invocations],
  };
}

test('synthetic three-stage simulation satisfies all criteria while preserving realAcceptanceExecuted=false', async () => {
  const { key, snapshots, invocations } = await buildThreeStageFixture({ synthetic: true });
  const verdict = evaluateAcceptance(snapshots, { expectedSha256: key.fingerprint });

  assert.equal(verdict.criteriaSatisfied, true);
  assert.equal(verdict.reasons.length, 0);
  assert.equal(verdict.realAcceptanceExecuted, false);
  assert.equal(verdict.passed, false);
  assert.equal(verdict.evidenceStatus, 'not-run-real-guest');

  // Verify every invoked command is strictly within the read-only allowlist.
  const forbiddenPattern = /\b(enable|disable|start|stop|restart|reload|reboot|shutdown|poweroff|sudo|su|enable-linger|disable-linger)\b/;
  for (const cmd of invocations) {
    assert.ok(
      ALLOWED_READONLY_COMMANDS.some(prefix => cmd.startsWith(prefix)),
      `Command outside read-only allowlist: ${cmd}`,
    );
    assert.equal(forbiddenPattern.test(cmd), false, `Forbidden mutating verb in command: ${cmd}`);
  }
});

test('injected collectors can never mark observations real even if synthetic is false', async () => {
  const { key, snapshots } = await buildThreeStageFixture({ synthetic: false });
  const verdict = evaluateAcceptance(snapshots, { expectedSha256: key.fingerprint });

  assert.equal(verdict.criteriaSatisfied, true);
  assert.equal(snapshots['pre-reboot'].executionMode, 'synthetic-simulation');
  assert.equal(verdict.realAcceptanceExecuted, false);
  assert.equal(verdict.passed, false);
  assert.equal(verdict.evidenceStatus, 'not-run-real-guest');
  assert.equal(verdict.summary.preRebootBootId, 'boot-pre-11111111');
  assert.equal(verdict.summary.postRebootBootId, 'boot-post-22222222');
  assert.equal(verdict.summary.ownerKeyFingerprint, key.fingerprint);
});

test('rejects missing evidence, unchanged boot_id, disabled linger, missing login, bad permissions, and key drift', async () => {
  const otherKey = makeOwnerKey();
  const cases = [
    {
      name: 'missing post-reboot stage',
      run: async () => {
        const { snapshots } = await buildThreeStageFixture({ synthetic: false });
        delete snapshots['post-reboot'];
        return evaluateAcceptance(snapshots);
      },
      expectReason: 'post-reboot:missing-snapshot',
    },
    {
      name: 'unchanged boot_id after reboot',
      run: async () => {
        const { snapshots } = await buildThreeStageFixture({
          synthetic: false,
          overrides: { post: { bootId: 'boot-pre-11111111' } },
        });
        return evaluateAcceptance(snapshots);
      },
      expectReason: 'post-reboot:boot-id-unchanged',
    },
    {
      name: 'linger disabled before reboot',
      run: async () => {
        const { snapshots } = await buildThreeStageFixture({
          synthetic: false,
          overrides: { pre: { linger: 'no' } },
        });
        return evaluateAcceptance(snapshots);
      },
      expectReason: 'pre-reboot:linger-not-enabled',
    },
    {
      name: 'linger disabled after reboot',
      run: async () => {
        const { snapshots } = await buildThreeStageFixture({
          synthetic: false,
          overrides: { post: { linger: 'no' } },
        });
        return evaluateAcceptance(snapshots);
      },
      expectReason: 'post-reboot:linger-not-enabled',
    },
    {
      name: 'missing active login session in post-login stage',
      run: async () => {
        const { snapshots } = await buildThreeStageFixture({
          synthetic: false,
          overrides: { login: { userState: 'lingering', sessions: '' } },
        });
        return evaluateAcceptance(snapshots);
      },
      expectReason: 'post-login:missing-active-login-session',
    },
    {
      name: 'systemd user manager unavailable',
      run: async () => {
        const { snapshots } = await buildThreeStageFixture({
          synthetic: false,
          overrides: { post: { showEnvCode: 1 } },
        });
        return evaluateAcceptance(snapshots);
      },
      expectReason: 'post-reboot:systemd-user-unavailable',
    },
    {
      name: 'service not enabled after reboot',
      run: async () => {
        const { snapshots } = await buildThreeStageFixture({
          synthetic: false,
          overrides: { post: { serviceEnabled: 'disabled' } },
        });
        return evaluateAcceptance(snapshots);
      },
      expectReason: 'post-reboot:service-not-enabled',
    },
    {
      name: 'owner key writable by group (0660)',
      run: async () => {
        const { snapshots } = await buildThreeStageFixture({
          synthetic: false,
          overrides: { post: { ownerKeyMode: 0o660 } },
        });
        return evaluateAcceptance(snapshots);
      },
      expectReason: 'post-reboot:owner-key-writable-by-group-or-other',
    },
    {
      name: 'owner key symlink refused',
      run: async () => {
        const { snapshots } = await buildThreeStageFixture({
          synthetic: false,
          overrides: { pre: { ownerKeyIsFile: false } },
        });
        return evaluateAcceptance(snapshots);
      },
      expectReason: 'pre-reboot:missing-owner-key',
    },
    {
      name: 'owner key fingerprint changed across reboot',
      run: async () => {
        const { snapshots } = await buildThreeStageFixture({
          synthetic: false,
          overrides: { post: { spki: otherKey.spki } },
        });
        return evaluateAcceptance(snapshots);
      },
      expectReason: 'post-reboot:owner-key-fingerprint-mismatch',
    },
    {
      name: 'daemon.json mode not 0600',
      run: async () => {
        const { snapshots } = await buildThreeStageFixture({
          synthetic: false,
          overrides: { post: { daemonMode: 0o644 } },
        });
        return evaluateAcceptance(snapshots);
      },
      expectReason: 'post-reboot:daemon-json-not-0600',
    },
    {
      name: 'daemon pid does not match systemd MainPID',
      run: async () => {
        const { snapshots } = await buildThreeStageFixture({
          synthetic: false,
          overrides: { post: { daemonPid: 9999 } },
        });
        return evaluateAcceptance(snapshots);
      },
      expectReason: 'post-reboot:daemon-pid-mismatch',
    },
    {
      name: 'cross-stage guestId mismatch',
      run: async () => {
        const { snapshots } = await buildThreeStageFixture({ synthetic: false });
        snapshots['post-reboot'].guestId = 'different-guest-99';
        return evaluateAcceptance(snapshots);
      },
      expectReason: 'cross-stage-guestId-mismatch',
    },
  ];

  for (const testCase of cases) {
    const verdict = await testCase.run();
    assert.equal(verdict.passed, false, `Expected failure for: ${testCase.name}`);
    assert.ok(
      verdict.reasons.includes(testCase.expectReason),
      `Expected reason "${testCase.expectReason}" for "${testCase.name}", got: ${verdict.reasons.join(', ')}`,
    );
  }
});

test('collectStageSnapshot refuses missing guest authorization or non-Linux platform', async () => {
  const { spki } = makeOwnerKey();
  const { ports, stateDir } = makeFakeGuestPorts({ spki });
  await assert.rejects(
    collectStageSnapshot({ stage: 'pre-reboot', guestId: '', stateDir }, ports),
    /authorized disposable guest id/i,
  );
  await assert.rejects(
    collectStageSnapshot({ stage: 'pre-reboot', guestId: 'guest-vm-disposable-01', stateDir }, { ...ports, platform: 'darwin' }),
    /requires Linux/i,
  );
});

test('CLI status reports realAcceptanceExecuted=false and capture refuses missing guest authorization', async () => {
  const statusOut = JSON.parse(execFileSync(process.execPath, [CLI_PATH, 'status'], { timeout: 2000, encoding: 'utf8' }));
  assert.equal(statusOut.realAcceptanceExecuted, false);
  assert.equal(statusOut.evidenceStatus, 'not-run-real-guest');

  assert.throws(() => {
    execFileSync(process.execPath, [CLI_PATH, 'capture', '--stage', 'pre-reboot'], {
      timeout: 2000, encoding: 'utf8',
      env: { PATH: process.env.PATH },
      stdio: 'pipe',
    });
  });

  // CLI verify with synthetic snapshots exits non-zero because realAcceptanceExecuted is false.
  const dir = await mkdtemp(join(tmpdir(), 'arc-166-cli-'));
  try {
    const { snapshots, key } = await buildThreeStageFixture({ synthetic: true });
    const prePath = join(dir, 'pre.json');
    const loginPath = join(dir, 'login.json');
    const postPath = join(dir, 'post.json');
    await writeFile(prePath, JSON.stringify(snapshots['pre-reboot']), { mode: 0o600 });
    await writeFile(loginPath, JSON.stringify(snapshots['post-login']), { mode: 0o600 });
    await writeFile(postPath, JSON.stringify(snapshots['post-reboot']), { mode: 0o600 });
    let stderrOrStdout = '';
    let exitedNonZero = false;
    try {
      execFileSync(process.execPath, [
        CLI_PATH, 'verify', '--expected-sha256', key.fingerprint,
        '--pre-reboot', prePath,
        '--post-login', loginPath,
        '--post-reboot', postPath,
      ], { timeout: 2000, encoding: 'utf8', stdio: 'pipe' });
    } catch (error) {
      exitedNonZero = error.status === 1;
      stderrOrStdout = String(error.stdout ?? '');
    }
    assert.equal(exitedNonZero, true);
    const verdict = JSON.parse(stderrOrStdout);
    assert.equal(verdict.criteriaSatisfied, true);
    assert.equal(verdict.realAcceptanceExecuted, false);
    assert.equal(verdict.passed, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('self-reported flags cannot promote three observations or replace the independent owner pin', async () => {
  const { snapshots, key } = await buildThreeStageFixture();
  for (const stage of Object.values(snapshots)) {
    stage.realAcceptanceRun = true;
    stage.executionMode = 'disposable-guest-readonly';
  }
  assert.ok(evaluateAcceptance(snapshots).reasons.includes('invalid-expected-sha256'));
  const result = await verifyGuestAcceptance(snapshots, { expectedSha256: key.fingerprint });
  assert.deepEqual(result.reasons, ['independent-attestation-required']);
  assert.equal(result.realAcceptanceExecuted, false);
  assert.equal(result.releaseAuthorized, false);
  assert.equal(result.passed, false);
  delete snapshots['post-login'].daemon;
  assert.equal(evaluateAcceptance(snapshots, { expectedSha256: key.fingerprint }).criteriaSatisfied, false);
});

test('owner scope and collector signatures cover every stage, instance, measurement and validity window', async () => {
  const { snapshots, key } = await buildThreeStageFixture();
  const owner = generateKeyPairSync('ed25519'), collector = generateKeyPairSync('ed25519');
  const encode = pair => pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const signed = (pair, body) => sign(null, Buffer.from(JSON.stringify(body)), pair.privateKey).toString('base64');
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const { guestId, stateDir, user, unitName } = snapshots['pre-reboot'];
  const enrollment = { guestId, user, stateDir, unitName, expectedSha256: key.fingerprint,
    instance: '4'.repeat(64), runId: 'c'.repeat(64), owner: encode(owner), collector: encode(collector),
    issuedAt: 1797840000000, expiresAt: 1797840100000 };
  const proof = { approval: signed(owner, ['arc-disposable-guest-v1', enrollment]), signatures: {} };
  for (const [stage, row] of Object.entries(snapshots)) {
    row.executionMode = 'disposable-guest-readonly';
    row.runId = enrollment.runId;
    proof.signatures[stage] = signed(collector, ['arc-guest-observation-v1', digest(enrollment), stage, digest(row)]);
  }
  const valid = (scope = enrollment, report = proof, now = 1797840090000) =>
    checkGuestProof(snapshots, key.fingerprint, report, scope, now);
  assert.equal(valid(), true);
  assert.equal(valid({ ...enrollment, instance: '8'.repeat(64) }), false);
  assert.equal(valid({ ...enrollment, runId: '9'.repeat(64) }), false);
  assert.equal(valid(enrollment, { ...proof, approval: '' }), false);
  assert.equal(valid(enrollment, proof, enrollment.expiresAt), false);
  assert.equal(valid(enrollment, { ...proof, signatures: {} }), false);
  snapshots['post-login'].daemon.pid++;
  assert.equal(valid(), false);
});
