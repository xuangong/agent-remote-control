#!/usr/bin/env node
// Staged read-only acceptance CLI for a disposable Linux guest.
// Never registers services, modifies host state, elevates privileges, or triggers reboots.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import {
  ALLOWED_READONLY_COMMANDS,
  REQUIRED_STAGES,
  SCHEMA_VERSION,
  collectStageSnapshot,
  verifyGuestAcceptance,
  validGuestId,
} from './lib/linux-guest-acceptance.mjs';

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = rest[i + 1];
    if (next && !next.startsWith('--')) {
      flags[key] = next;
      i++;
    } else {
      flags[key] = 'true';
    }
  }
  return { command, flags };
}

function usage() {
  return [
    'Usage:',
    '  node scripts/linux-guest-restart-acceptance.mjs status',
    '  node scripts/linux-guest-restart-acceptance.mjs capture \\',
    '    --stage <pre-reboot|post-login|post-reboot> \\',
    '    --guest <disposable-guest-id> --run <64-hex> \\',
    '    --state-dir <path> [--unit <service-name>] [--out <snapshot.json>]',
    '  node scripts/linux-guest-restart-acceptance.mjs verify \\',
    '    --pre-reboot <file.json> --post-login <file.json> --post-reboot <file.json> \\',
    '    --expected-sha256 <64-hex> --proof <file.json> [--out <verdict.json>]',
    '',
    'This tool is strictly read-only. It never installs services, enables linger, elevates privileges, or reboots.',
  ].join('\n');
}

async function writePrivateJson(filePath, value) {
  const resolved = resolve(filePath);
  await mkdir(dirname(resolved), { recursive: true, mode: 0o700 });
  await writeFile(resolved, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));

  if (!command || command === '--help' || command === '-h' || command === 'help') {
    console.log(usage());
    return;
  }

  if (command === 'status') {
    console.log(JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      realAcceptanceExecuted: false, releaseAuthorized: false,
      evidenceStatus: 'not-run-real-guest',
      requiredStages: REQUIRED_STAGES,
      allowedReadonlyCommands: ALLOWED_READONLY_COMMANDS,
      note: 'Real disposable Linux guest acceptance has not been executed in this repository checkout.',
    }, null, 2));
    return;
  }

  if (command === 'capture') {
    const stage = flags.stage;
    const guestId = flags.guest || process.env.ARC_DISPOSABLE_LINUX_GUEST_ID;
    if (!validGuestId(guestId)) {
      console.error('Refused: pass --guest <id> or set ARC_DISPOSABLE_LINUX_GUEST_ID (8-128 safe chars) for an explicitly authorized disposable Linux guest.');
      process.exitCode = 2;
      return;
    }
    const snapshot = await collectStageSnapshot({
      stage,
      guestId, runId: flags.run,
      stateDir: flags['state-dir'],
      unitName: flags.unit,
    });
    if (flags.out) {
      await writePrivateJson(flags.out, snapshot);
    }
    console.log(JSON.stringify(snapshot, null, 2));
    return;
  }

  if (command === 'verify') {
    const snapshots = {};
    for (const stage of REQUIRED_STAGES) {
      const filePath = flags[stage];
      if (!filePath) continue;
      snapshots[stage] = JSON.parse(await readFile(resolve(filePath), 'utf8'));
    }
    const verdict = await verifyGuestAcceptance(snapshots, {
      proof: flags.proof ? JSON.parse(await readFile(resolve(flags.proof), 'utf8')) : undefined,
      expectedSha256: flags['expected-sha256'],
    });
    if (flags.out) {
      await writePrivateJson(flags.out, verdict);
    }
    console.log(JSON.stringify(verdict, null, 2));
    if (!verdict.passed) {
      process.exitCode = 1;
    }
    return;
  }

  console.error(`Unknown command: ${command}\n\n${usage()}`);
  process.exitCode = 2;
}

main().catch(error => {
  console.error(error?.message || String(error));
  process.exitCode = 1;
});
