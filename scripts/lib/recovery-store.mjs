// Single-host independent authority store. Never infer a new database from a missing path.
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { operatorDirectory } from './owner-observation.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function check(ok) {
  if (!ok) throw Error('Recovery authority store unavailable');
}
function identity(file) {
  operatorDirectory(dirname(file));
  const stat = lstatSync(file, { bigint: true });
  check(stat.isFile() && stat.uid === BigInt(process.getuid()) && stat.nlink === 1n && (stat.mode & 0o7777n) === 0o600n);
  return stat.dev + '/' + stat.ino;
}

export function initializeRecoveryStore(file, approvalKey) {
  operatorDirectory(dirname(file));
  check(approvalKey.type === 'public' && approvalKey.asymmetricKeyType === 'ed25519');
  const anchor = hash(approvalKey.export({ type: 'spki', format: 'der' }));
  closeSync(openSync(file, 'wx', 0o600));
  const db = new DatabaseSync(file);
  const store = randomUUID();
  try {
    db.exec(`PRAGMA synchronous=FULL; BEGIN IMMEDIATE;
      CREATE TABLE clock (store TEXT PRIMARY KEY, anchor TEXT NOT NULL, latest INTEGER NOT NULL);
      CREATE TABLE leases (attempt TEXT PRIMARY KEY, machine TEXT NOT NULL, installation TEXT NOT NULL,
        host TEXT NOT NULL, until INTEGER NOT NULL, grant BLOB NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
      CREATE UNIQUE INDEX physical ON leases(machine) WHERE revoked=0;
      CREATE UNIQUE INDEX installed ON leases(installation) WHERE revoked=0;
      CREATE UNIQUE INDEX registered ON leases(host) WHERE revoked=0;
      CREATE TABLE archive (machine TEXT NOT NULL, installation TEXT NOT NULL, digest TEXT NOT NULL,
        body BLOB NOT NULL, attempt TEXT NOT NULL, PRIMARY KEY(machine, installation, digest));
      CREATE TABLE intents (slot TEXT PRIMARY KEY, attempt TEXT NOT NULL UNIQUE, body BLOB NOT NULL,
        payload BLOB, signature BLOB, dispatch BLOB);
      CREATE TABLE approvals (attempt TEXT, action TEXT, digest TEXT, signature BLOB NOT NULL,
        PRIMARY KEY(attempt, action, digest));`);
    db.prepare('INSERT INTO clock VALUES (?,?,0)').run(store, anchor);
    db.exec('COMMIT');
  } finally { db.close(); }
  const parent = openSync(dirname(file), 'r');
  try { fsyncSync(parent); } finally { closeSync(parent); }
  return store;
}

// The caller verifies the signed grant first. Acquisition always inserts a new attempt.
// A replacement process cannot inherit a live grant, even with an identical signed document.
export function acquireStore(file, grant, signature, approvalKey, now) {
  const inode = identity(file);
  const db = new DatabaseSync(file);
  const { store, machine, active } = grant;
  const { request, startedAt, expiresAt } = active;
  const { attemptId } = request;
  const { host, installation } = request.plan?.hosts[0] ?? request;
  const anchor = hash(approvalKey.export({ type: 'spki', format: 'der' }));
  const query = sql => db.prepare(sql);
  const revoke = () => query('UPDATE leases SET revoked=1 WHERE attempt=?').run(attemptId);
  function transaction(change, acquire = false) {
    check(identity(file) === inode);
    db.exec('BEGIN IMMEDIATE');
    try {
      const clock = query('SELECT latest FROM clock WHERE store=? AND anchor=?').get(store, anchor);
      const time = now();
      check(clock && Number.isSafeInteger(time));
      if (time < clock.latest) {
        db.exec('UPDATE leases SET revoked=1; COMMIT');
        throw Error('Authority clock regressed');
      }
      query('UPDATE clock SET latest=?').run(time);
      query('UPDATE leases SET revoked=1 WHERE until<=?').run(time);
      const current = query('SELECT revoked FROM leases WHERE attempt=?').get(attemptId);
      if (time < startedAt || time >= expiresAt || (acquire ? current : current?.revoked !== 0)) {
        db.exec('COMMIT');
        throw Error('Inactive recovery lease');
      }
      const result = change(time);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }
  try {
    db.exec('PRAGMA busy_timeout=1000; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF');
    transaction(() => {
      if (request.stage === 'verify') {
        const previous = query(`SELECT leases.grant FROM leases JOIN intents USING(attempt)
          WHERE machine=? AND installation=? AND host=? AND slot=? AND dispatch IS NOT NULL`)
          .get(machine, installation, host, hash(JSON.stringify(['arc-update-intent-v1', installation, request.generation])));
        const prior = JSON.parse(Buffer.from(previous.grant)).grant;
        check(prior.baseline === grant.baseline && prior.active.configDigest === active.dispatchPin);
      }
      const saved = Buffer.from(JSON.stringify({ grant, signature: signature.toString('base64') }));
      query('INSERT INTO leases(attempt,machine,installation,host,until,grant) VALUES (?,?,?,?,?,?)')
        .run(attemptId, machine, installation, host, expiresAt, saved);
    }, true);
  } catch (error) { db.close(); throw error; }

  function mutate(action, bytes, signature, change) {
    return transaction(() => {
      query('INSERT OR IGNORE INTO approvals VALUES (?,?,?,?)').run(attemptId, action, hash(bytes), signature);
      return change();
    });
  }
  function archived(id) {
    return transaction(() => {
      const bytes = Buffer.from(query('SELECT body FROM archive WHERE machine=? AND installation=? AND digest=?')
        .get(machine, installation, id).body);
      check(hash(bytes) === id);
      return bytes;
    });
  }
  const intent = slot => query('SELECT * FROM intents WHERE slot=? AND attempt=?').get(slot, attemptId);
  return {
    time: () => transaction(time => time),
    revoke: () => transaction(revoke),
    close: () => db.close(),
    archived,
    retain(bytes, signature) {
      mutate('retain', bytes, signature, () => {
        query('INSERT OR IGNORE INTO archive VALUES (?,?,?,?,?)').run(machine, installation, hash(bytes), bytes, attemptId);
      });
      check(archived(hash(bytes)).equals(bytes));
    },
    claim(slot, bytes, signature) {
      mutate('claim', bytes, signature, () => query('INSERT INTO intents(slot,attempt,body) VALUES (?,?,?)')
        .run(slot, attemptId, bytes));
    },
    intent: slot => transaction(() => Buffer.from(intent(slot).body)),
    signing(slot, bytes, signature) {
      mutate('sign', bytes, signature, () => check(query(
        'UPDATE intents SET payload=? WHERE slot=? AND attempt=? AND payload IS NULL').run(bytes, slot, attemptId).changes === 1));
    },
    signed(slot, bytes, signature) {
      transaction(() => check(query('UPDATE intents SET signature=? WHERE slot=? AND attempt=? AND payload=? AND signature IS NULL')
        .run(signature, slot, attemptId, bytes).changes === 1));
    },
    dispatch(slot, bytes, signature, payload, signed) {
      mutate('dispatch', bytes, signature, () => check(query(
        'UPDATE intents SET dispatch=? WHERE slot=? AND attempt=? AND payload=? AND signature=? AND dispatch IS NULL')
        .run(bytes, slot, attemptId, payload, signed).changes === 1));
    },
  };
}
