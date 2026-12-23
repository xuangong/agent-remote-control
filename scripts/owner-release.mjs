// Run from a private owner terminal on an independent machine.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createJournal, finishJournal, retryOffline, startJournal } from './lib/owner-fleet.mjs';

async function main([command, directory, plan]) {
  if (!directory || !['init', 'status', 'events', 'resume', 'stop', 'recover', 'rollback'].includes(command))
    throw Error('Usage: node scripts/owner-release.mjs init|status|events|resume|stop|recover|rollback PRIVATE_DIRECTORY [PLAN|INDEX|OFFSET]');
  process.umask(0o077);
  const info = lstatSync(directory);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077))
    throw Error('Require an owner-only directory');
  const driver = resolve(directory, 'driver');
  const fingerprint = () => createHash('sha256').update(readFileSync(driver)).digest('hex');
  const path = resolve(directory, 'release.sqlite');
  if (command !== 'init' && !lstatSync(path).isFile()) throw Error('Missing release journal');
  const readOnly = ['status', 'events'].includes(command);
  const db = new DatabaseSync(path, { readOnly });
  db.exec('PRAGMA busy_timeout=3000');
  if (!readOnly) db.exec('PRAGMA synchronous=FULL');
  if (command === 'init') {
    const state = createJournal(JSON.parse(readFileSync(plan, 'utf8')), fingerprint());
    db.exec('CREATE TABLE IF NOT EXISTS journal (id INTEGER PRIMARY KEY CHECK(id=1), record TEXT NOT NULL)');
    db.prepare('INSERT INTO journal VALUES (1, ?)').run(JSON.stringify(state));
  }
  const read = () => JSON.parse(db.prepare('SELECT record FROM journal WHERE id=1').get().record);
  function update(change) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const state = read();
      const next = change(state);
      db.prepare('UPDATE journal SET record=? WHERE id=1').run(JSON.stringify(state));
      db.exec('COMMIT');
      return next;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  if (!readOnly && command !== 'init') {
    if (plan !== undefined && !/^(0|[1-9][0-9]*)$/.test(plan)) throw Error('invalid installation index');
    const requests = update(state => startJournal(state, command, plan === undefined ? undefined : Number(plan)));
    async function run(request) {
      while (request) {
        const current = read();
        const active = current.installations ?? [current];
        if (!active.some(row => row.attemptId === request.attemptId)) throw Error('attempt stopped');
        let receipt;
        try {
          if (fingerprint() === current.driverDigest) {
            const output = await new Promise((resolveOutput, reject) => {
              const child = execFile(driver, [], { cwd: resolve(directory), encoding: 'utf8',
                timeout: 60000, killSignal: 'SIGKILL', maxBuffer: 65536, env: { PATH: '/usr/bin:/bin' } },
              (error, stdout) => error ? reject(error) : resolveOutput(stdout));
              child.stdin.on('error', reject);
              child.stdin.end(JSON.stringify(request));
            });
            receipt = JSON.parse(output);
          }
        } catch { /* Loss of the channel leaves the dispatched effect uncertain. */ }
        const attempt = request.attemptId;
        request = update(state => finishJournal(state, request, receipt));
        if (!request && read().installations?.some(row => row.status === 'offline' && row.waitingFor === attempt)) {
          await delay(15000);
          request = update(state => retryOffline(state, attempt));
        }
      }
    }
    const results = await Promise.allSettled(requests.map(run));
    const rejected = results.find(result => result.status === 'rejected');
    if (rejected) throw rejected.reason;
  }
  const result = read();
  db.close();
  if (command === 'events') {
    const offset = Number(plan ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0) throw Error('Invalid event offset');
    result.history.slice(offset).forEach((event, i) => {
      console.log(JSON.stringify({ releaseId: result.releaseId, offset: offset + i, event }));
    });
    return;
  }
  console.log(JSON.stringify(result, null, 2));
  if (command !== 'status' && result.status === 'failed') process.exitCode = 1;
}

try { await main(process.argv.slice(2)); }
catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
