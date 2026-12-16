/** A Durable Object bookmark covers the entire database. Keep a separate, bounded copy of just the inboxes being transferred. */
import { createHash } from 'node:crypto';
import type { HostedRelayState } from '@orchardworks/agent-relay-core';

const CHUNK = 256 * 1024;
const LIMIT = 8 * 1024 * 1024;
type Team = NonNullable<HostedRelayState['tenants'][number]['broker']['teams']>[number];
type Backup = { version: 1; groups: { namespace: string; botId: string; teams: Team[]; archive: string | null }[] };
type Receipt = { digest: string; bookmark: string; proof: string; bytes: number; created: number };
const digestOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

const bookmarkProof = (digest: string, bookmark: string) => createHash('sha256').update(digest).update(bookmark).digest('hex');

function transferred(current: HostedRelayState, next: HostedRelayState, archives: ReadonlyMap<string, string>): Backup {
  const groups: Backup['groups'] = [];
  const previous = new Map(current.tenants.map(tenant => [tenant.namespace, tenant.broker.teams]));
  for (const { namespace, broker } of next.tenants) {
    const before = previous.get(namespace);
    if (!before || before === broker.teams) continue;
    const retired = new Set(broker.teams?.filter(team => team.inbox && team.status === 'archived').map(team => team.id));
    const bots = new Set(before.flatMap(team => team.inbox && team.status !== 'archived' && retired.has(team.id) ? [team.inbox.botId] : []));
    for (const botId of bots) {
      const teams = before.filter(team => team.inbox?.botId === botId && team.status !== 'archived');
      groups.push({ namespace, botId, teams, archive: archives.get(JSON.stringify([namespace, botId])) ?? null });
    }
  }
  return { version: 1, groups };
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Inbox recovery point verification failed.');
}

/** Private recovery reader. Never include its return value in Worker logs or HTTP responses. */
export function readInboxRecovery(sql: SqlStorage, digest: string) {
  const receipt = sql.exec<Receipt>('SELECT * FROM relay_inbox_recovery WHERE digest = ?', digest).toArray()[0];
  check(receipt && receipt.bookmark.trim() && receipt.bytes > 0 && receipt.bytes <= LIMIT);
  check(receipt.proof === bookmarkProof(digest, receipt.bookmark));
  const rows = sql.exec<{ ordinal: number; data: ArrayBuffer }>('SELECT ordinal, data FROM relay_inbox_recovery_chunks WHERE digest = ? ORDER BY ordinal', digest).toArray();
  check(rows.length === Math.ceil(receipt.bytes / CHUNK));
  const bytes = new Uint8Array(receipt.bytes);
  rows.forEach(({ ordinal, data }, index) => {
    check(ordinal === index && data.byteLength === Math.min(CHUNK, bytes.length - index * CHUNK));
    bytes.set(new Uint8Array(data), index * CHUNK);
  });
  check(digestOf(bytes) === digest);
  const backup = JSON.parse(new TextDecoder().decode(bytes)) as Backup;
  check(backup.version === 1 && backup.groups.length);
  return { receipt, backup };
}

export async function protectInboxHandoffs(storage: DurableObjectStorage, current: HostedRelayState, next: HostedRelayState, archives: ReadonlyMap<string, string>) {
  const backup = transferred(current, next, archives);
  if (!backup.groups.length) return;
  const { sql } = storage;
  let stage = 'capacity';
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(backup));
    check(bytes.length <= LIMIT);
    const digest = digestOf(bytes);
    stage = 'bookmark';
    const bookmark = await storage.getCurrentBookmark();
    check(bookmark.trim());
    stage = 'write';
    storage.transactionSync(() => {
      sql.exec('CREATE TABLE IF NOT EXISTS relay_inbox_recovery (digest TEXT PRIMARY KEY, bookmark TEXT NOT NULL, proof TEXT NOT NULL, bytes INTEGER NOT NULL, created INTEGER NOT NULL)');
      sql.exec('CREATE TABLE IF NOT EXISTS relay_inbox_recovery_chunks (digest TEXT NOT NULL, ordinal INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (digest, ordinal))');
      if (!sql.exec('SELECT digest FROM relay_inbox_recovery WHERE digest = ?', digest).toArray().length) {
        stage = 'capacity';
        const used = sql.exec<{ total: number }>('SELECT COALESCE(SUM(bytes), 0) AS total FROM relay_inbox_recovery').toArray()[0]!.total;
        check(used + bytes.length <= LIMIT);
        stage = 'write';
        sql.exec('INSERT INTO relay_inbox_recovery VALUES (?, ?, ?, ?, ?)', digest, bookmark, bookmarkProof(digest, bookmark), bytes.length, Date.now());
        for (let i = 0; i < bytes.length; i += CHUNK) {
          sql.exec('INSERT INTO relay_inbox_recovery_chunks VALUES (?, ?, ?)', digest, i / CHUNK, bytes.slice(i, i + CHUNK).buffer);
        }
      }
    });
    stage = 'sync';
    await storage.sync();
    stage = 'verify';
    const { receipt } = readInboxRecovery(sql, digest);
    console.info(JSON.stringify({ event: 'inbox_recovery_verified', digest, bytes: receipt.bytes, created: receipt.created,
      groups: backup.groups.length, archives: backup.groups.filter(group => group.archive !== null).length }));
  } catch {
    console.error(JSON.stringify({ event: 'inbox_recovery_refused', stage }));
    throw new Error('Inbox handoff deferred until a recovery point is available.');
  }
}
