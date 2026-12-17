import { protectInboxHandoffs } from './inbox-recovery.js';
import { createHmac } from 'node:crypto';
import { SQL_READABLE_SNAPSHOT_FORMATS, SQL_SNAPSHOT_FORMAT, decodeSqlSnapshot, encodeSqlSnapshot, type SqlManifest, type SqlChunk, type SqlEncodedRecord, type SqlSnapshotFormat } from './storage-codec.js';
import { emptyRelayState, hostedAuthStateConfig, hostedAuthStorageIdentity, HostedRecordCache, resolveHostedAuth, validateRelayState, type HostedAuthOptions, type HostedRecordCacheOptions, type HostedRelayState, type RelayStateCommitStats, type RelayStateStore, type StoredBoardArchives } from '@orchardworks/agent-relay-core';

type RecordKind = 'sessionTitle' | 'sessionTitleRevision' | 'favoritesTree' | 'sessionMigration' | 'sessionStar' | 'preview' | 'securityEvent' | 'session' | 'tenant' | 'deviceKey' | 'host' | 'binding' | 'creation' | 'share' | 'reservation' | 'loginChallenge' | 'consumedProof';
type StoredRecord = { kind: RecordKind; owner: string; key: string; version: number; value: string };
const recordTable = (kind: RecordKind) => kind === 'sessionTitle' || kind === 'sessionTitleRevision' ? 'relay_session_titles' : kind === 'favoritesTree' ? 'relay_favorites_trees' : kind === 'sessionMigration' ? 'relay_session_migrations' : kind === 'sessionStar' ? 'relay_session_stars' : kind === 'preview' ? 'relay_previews' : kind === 'securityEvent' ? 'relay_security_events' : 'relay_records';
const recordId = (record: Pick<StoredRecord, 'kind' | 'owner' | 'key'>) => JSON.stringify([record.kind, record.owner, record.key]);

const legacyTables = ['relay_records', 'relay_security_events', 'relay_previews', 'relay_session_stars',
  'relay_session_migrations', 'relay_favorites_trees', 'relay_session_titles'] as const;
/** Complete chunked snapshot publication shares the existing atomic transaction and durability gate. */
export class SqliteRelayStore implements RelayStateStore {
  readonly initial: HostedRelayState;
  /**
   * The bots' board archives, one row per account and bot in a table of their own that a Relay without archives never reads or
   * writes (bot-board.md K6), written in the same transaction as the snapshot.
   */
  readonly boardArchives: { initial?: StoredBoardArchives };
  /** The archive rows as stored, by `[namespace, botId]`. */
  private archiveRows = new Map<string, string>();
  /** What reading the stored snapshot took, for diagnostics. */
  readonly loaded: { records: number; bytes: number; durationMs: number };
  private records: Map<string, SqlEncodedRecord> = new Map();
  private format: number;
  private durabilityUnknown = false;
  /** Encodings of the last snapshot encoded; a commit encodes only the records that changed since. */
  private readonly cache: HostedRecordCache;
  constructor(private readonly storage: DurableObjectStorage, private readonly auth: HostedAuthOptions, options: { cache?: HostedRecordCacheOptions } = {}) {
    const started = performance.now();
    this.cache = new HostedRecordCache(options.cache);
    auth = this.auth = resolveHostedAuth(auth);
    const config = hostedAuthStateConfig(auth);
    // Flatten the shared identity to retain the original Gateway fingerprint bytes.
    // The fingerprint identity keeps its original name: stored state is bound to it.
    const fingerprint = createHmac('sha256', auth.secret).update(JSON.stringify(['agent-remote-cloudflare', 1, ...JSON.parse(hostedAuthStorageIdentity(auth))])).digest('hex');
    storage.transactionSync(() => {
      storage.sql.exec('DROP TABLE IF EXISTS relay_team_resource_chunks');
      storage.sql.exec(`CREATE TABLE IF NOT EXISTS relay_metadata (
        id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, origin TEXT NOT NULL, issuer TEXT NOT NULL, fingerprint TEXT NOT NULL
      )`);
      storage.sql.exec(`CREATE TABLE IF NOT EXISTS relay_records (
        kind TEXT NOT NULL CHECK (kind IN ('session','tenant','deviceKey','host','binding','creation','share','reservation','loginChallenge','consumedProof')),
        owner TEXT NOT NULL, key TEXT NOT NULL, version INTEGER NOT NULL CHECK (version = 1), value TEXT NOT NULL CHECK (json_valid(value)),
        PRIMARY KEY (kind, owner, key)
      )`);
      storage.sql.exec(`CREATE TABLE IF NOT EXISTS relay_security_events (kind TEXT NOT NULL CHECK (kind = 'securityEvent'), owner TEXT NOT NULL, key TEXT NOT NULL, version INTEGER NOT NULL CHECK (version = 1), value TEXT NOT NULL CHECK (json_valid(value)), PRIMARY KEY (kind, owner, key))`);
      storage.sql.exec(`CREATE TABLE IF NOT EXISTS relay_previews (kind TEXT NOT NULL CHECK (kind = 'preview'), owner TEXT NOT NULL, key TEXT NOT NULL, version INTEGER NOT NULL CHECK (version = 1), value TEXT NOT NULL CHECK (json_valid(value)), PRIMARY KEY (kind, owner, key))`);
      storage.sql.exec(`CREATE TABLE IF NOT EXISTS relay_session_stars (kind TEXT NOT NULL CHECK (kind = 'sessionStar'), owner TEXT NOT NULL, key TEXT NOT NULL, version INTEGER NOT NULL CHECK (version = 1), value TEXT NOT NULL CHECK (json_valid(value)), PRIMARY KEY (kind, owner, key))`);
      storage.sql.exec(`CREATE TABLE IF NOT EXISTS relay_session_migrations (kind TEXT NOT NULL CHECK (kind = 'sessionMigration'), owner TEXT NOT NULL, key TEXT NOT NULL, version INTEGER NOT NULL CHECK (version = 1), value TEXT NOT NULL CHECK (json_valid(value)), PRIMARY KEY (kind, owner, key))`);
      storage.sql.exec(`CREATE TABLE IF NOT EXISTS relay_favorites_trees (kind TEXT NOT NULL CHECK (kind = 'favoritesTree'), owner TEXT NOT NULL, key TEXT NOT NULL, version INTEGER NOT NULL CHECK (version = 1), value TEXT NOT NULL CHECK (json_valid(value)), PRIMARY KEY (kind, owner, key))`);
      storage.sql.exec(`CREATE TABLE IF NOT EXISTS relay_session_titles (kind TEXT NOT NULL CHECK (kind IN ('sessionTitle', 'sessionTitleRevision')), owner TEXT NOT NULL, key TEXT NOT NULL, version INTEGER NOT NULL CHECK (version = 1), value TEXT NOT NULL CHECK (json_valid(value)), PRIMARY KEY (kind, owner, key))`);
      storage.sql.exec(`CREATE TABLE IF NOT EXISTS relay_board_archives (
        namespace TEXT NOT NULL, bot_id TEXT NOT NULL, items TEXT NOT NULL CHECK (json_valid(items)), PRIMARY KEY (namespace, bot_id)
      )`);
      storage.sql.exec(`CREATE TABLE IF NOT EXISTS relay_snapshot_manifests (
        kind TEXT NOT NULL, identity TEXT NOT NULL CHECK (length(identity) = 64), format INTEGER NOT NULL,
        byte_length INTEGER NOT NULL, chunk_count INTEGER NOT NULL, digest TEXT NOT NULL CHECK (length(digest) = 64),
        PRIMARY KEY (kind, identity)
      )`);
      storage.sql.exec(`CREATE TABLE IF NOT EXISTS relay_snapshot_chunks (
        kind TEXT NOT NULL, identity TEXT NOT NULL CHECK (length(identity) = 64), ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
        bytes BLOB NOT NULL CHECK (typeof(bytes) = 'blob' AND length(bytes) BETWEEN 1 AND 262144),
        PRIMARY KEY (kind, identity, ordinal)
      )`);
      const metadata = storage.sql.exec('SELECT * FROM relay_metadata WHERE id = 1').toArray()[0];
      if (metadata) {
        if (![2, ...SQL_READABLE_SNAPSHOT_FORMATS].includes(metadata.version as number) || metadata.origin !== config.origin || metadata.issuer !== config.issuer || metadata.fingerprint !== fingerprint) {
          throw new Error('Relay configuration does not match persisted state.');
        }
      } else {
        if (storage.sql.exec('SELECT identity FROM relay_snapshot_manifests LIMIT 1').toArray().length || storage.sql.exec('SELECT identity FROM relay_snapshot_chunks LIMIT 1').toArray().length || storage.sql.exec('SELECT key FROM relay_session_titles LIMIT 1').toArray().length || storage.sql.exec('SELECT key FROM relay_favorites_trees LIMIT 1').toArray().length || storage.sql.exec('SELECT key FROM relay_session_migrations LIMIT 1').toArray().length || storage.sql.exec('SELECT key FROM relay_session_stars LIMIT 1').toArray().length || storage.sql.exec('SELECT key FROM relay_records LIMIT 1').toArray().length || storage.sql.exec('SELECT key FROM relay_security_events LIMIT 1').toArray().length || storage.sql.exec('SELECT key FROM relay_previews LIMIT 1').toArray().length) throw new Error('Relay metadata is missing.');
        storage.sql.exec('INSERT INTO relay_metadata (id, version, origin, issuer, fingerprint) VALUES (1, 2, ?, ?, ?)', config.origin, config.issuer, fingerprint);
      }
    });
    const metadata = storage.sql.exec('SELECT version FROM relay_metadata WHERE id = 1').toArray()[0]!;
    this.format = metadata.version as number;
    const legacyRows = legacyTables.flatMap(table => storage.sql.exec<StoredRecord>(`SELECT kind, owner, key, version, value FROM ${table}`).toArray().map(row => {
      if (recordTable(row.kind) !== table) throw new Error('Invalid legacy Relay table kind.');
      return row;
    }));
    const manifests = storage.sql.exec<SqlManifest>('SELECT kind, identity, format, byte_length, chunk_count, digest FROM relay_snapshot_manifests').toArray();
    const chunks = storage.sql.exec<Omit<SqlChunk, 'bytes'> & { bytes: ArrayBuffer }>('SELECT kind, identity, ordinal, bytes FROM relay_snapshot_chunks').toArray();
    if (this.format === 2) {
      if (manifests.length || chunks.length) throw new Error('Unmarked mixed SQL snapshot formats.');
      if (new Set(legacyRows.map(recordId)).size !== legacyRows.length) throw new Error('Duplicate legacy Relay identity.');
      this.initial = validateRelayState(decode(legacyRows, auth), auth, true);
    } else {
      if (legacyRows.length) throw new Error(`Legacy records remain in SQL snapshot format ${this.format}.`);
      this.initial = decodeSqlSnapshot(manifests, chunks, auth, this.format as SqlSnapshotFormat, this.cache);
      // The rows as stored, not as the loaded state encodes: a state an earlier build wrote may hold rows the load dropped or
      // converted, and the next commit has to replace or delete them.
      this.records = new Map(manifests.map(manifest => [JSON.stringify([manifest.kind, manifest.identity]), { manifest, chunks: [] }]));
    }
    const archiveRows = storage.sql.exec<{ namespace: string; bot_id: string; items: string }>('SELECT namespace, bot_id, items FROM relay_board_archives ORDER BY namespace, bot_id').toArray();
    this.archiveRows = new Map(archiveRows.map(row => [JSON.stringify([row.namespace, row.bot_id]), row.items]));
    const accounts = new Map<string, StoredBoardArchives['accounts'][number]>();
    for (const row of archiveRows) {
      const account = accounts.get(row.namespace) ?? { namespace: row.namespace, archives: [] };
      account.archives.push({ botId: row.bot_id, items: JSON.parse(row.items) });
      accounts.set(row.namespace, account);
    }
    this.boardArchives = archiveRows.length ? { initial: { version: 1, accounts: [...accounts.values()] } } : {};
    this.loaded = { records: manifests.length + legacyRows.length, bytes: manifests.reduce((total, row) => total + row.byte_length, 0), durationMs: performance.now() - started };
  }
  protectInboxHandoffs(current: HostedRelayState, next: HostedRelayState): Promise<void> {
    return protectInboxHandoffs(this.storage, current, next, this.archiveRows);
  }
  async commit(state: HostedRelayState, boardArchives?: StoredBoardArchives): Promise<RelayStateCommitStats> {
    if (this.durabilityUnknown) throw new Error('Relay SQL durability is unknown.');
    const next = encodeSqlSnapshot(state, this.auth, SQL_SNAPSHOT_FORMAT, this.cache);
    const archiveRows = boardArchives ? new Map(boardArchives.accounts.flatMap(account => account.archives.map(archive => [JSON.stringify([account.namespace, archive.botId]), JSON.stringify(archive.items)] as const))) : this.archiveRows;
    let written = 0;
    this.storage.transactionSync(() => {
      for (const id of this.archiveRows.keys()) if (!archiveRows.has(id)) this.storage.sql.exec('DELETE FROM relay_board_archives WHERE namespace = ? AND bot_id = ?', ...JSON.parse(id) as [string, string]);
      for (const [id, items] of archiveRows) {
        if (this.archiveRows.get(id) === items) continue;
        const [namespace, botId] = JSON.parse(id) as [string, string];
        this.storage.sql.exec('INSERT INTO relay_board_archives (namespace, bot_id, items) VALUES (?, ?, ?) ON CONFLICT (namespace, bot_id) DO UPDATE SET items = excluded.items', namespace, botId, items);
      }
      for (const [id, record] of this.records) {
        if (next.records.has(id)) continue;
        this.storage.sql.exec('DELETE FROM relay_snapshot_chunks WHERE kind = ? AND identity = ?', record.manifest.kind, record.manifest.identity);
        this.storage.sql.exec('DELETE FROM relay_snapshot_manifests WHERE kind = ? AND identity = ?', record.manifest.kind, record.manifest.identity);
      }
      for (const [id, record] of next.records) {
        const row = record.manifest; const previous = this.records.get(id)?.manifest;
        if (previous && previous.format === row.format && previous.digest === row.digest && previous.byte_length === row.byte_length && previous.chunk_count === row.chunk_count) continue;
        written++;
        this.storage.sql.exec('DELETE FROM relay_snapshot_chunks WHERE kind = ? AND identity = ?', row.kind, row.identity);
        this.storage.sql.exec(`INSERT INTO relay_snapshot_manifests (kind, identity, format, byte_length, chunk_count, digest) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT (kind, identity) DO UPDATE SET format = excluded.format, byte_length = excluded.byte_length, chunk_count = excluded.chunk_count, digest = excluded.digest`,
          row.kind, row.identity, row.format, row.byte_length, row.chunk_count, row.digest);
        for (const chunk of record.chunks) {
          const bytes = chunk.bytes instanceof Uint8Array ? chunk.bytes.slice().buffer : chunk.bytes;
          this.storage.sql.exec('INSERT INTO relay_snapshot_chunks (kind, identity, ordinal, bytes) VALUES (?, ?, ?, ?)', chunk.kind, chunk.identity, chunk.ordinal, bytes);
        }
      }
      if (this.format === 2) for (const table of legacyTables) this.storage.sql.exec(`DELETE FROM ${table}`);
      // Older readers check this marker before reading any state, so they never read the new layout.
      if (this.format !== SQL_SNAPSHOT_FORMAT) this.storage.sql.exec('UPDATE relay_metadata SET version = ? WHERE id = 1', SQL_SNAPSHOT_FORMAT);
    });
    // A rejected sync does not prove rollback; the caller closes publication and restart revalidates exposed SQL.
    try { await this.storage.sync(); } catch (error) { this.durabilityUnknown = true; throw error; }
    this.records = next.records; this.format = SQL_SNAPSHOT_FORMAT; this.archiveRows = archiveRows;
    return { records: next.records.size, bytes: next.costs.reduce((total, cost) => total + cost.byteLength, 0), encoded: next.encoded, written };
  }
}

function encodeLegacyRecords(state: HostedRelayState) {
  const records = new Map<string, StoredRecord>();
  function add(kind: RecordKind, owner: string, key: string, value: unknown) {
    const row = { kind, owner, key, version: 1, value: JSON.stringify(value) }; records.set(recordId(row), row);
  }
  if (state.sessionTitleRevision !== undefined) add('sessionTitleRevision', '', 'revision', state.sessionTitleRevision);
  for (const session of state.sessionTitles ?? []) add('sessionTitle', '', JSON.stringify([session.hostId, session.providerId, session.nativeSessionId]), session);
  for (const item of state.sessionMigrations ?? []) add('sessionMigration', item.subject, item.id, item);
  for (const tree of state.favoritesTrees ?? []) add('favoritesTree', tree.subject, 'tree', tree);
  for (const star of state.sessionStars ?? []) add('sessionStar', star.subject, JSON.stringify([star.hostId, star.providerId, star.nativeSessionId]), star);
  for (const event of state.securityEvents ?? []) add('securityEvent', '', event.id, event);
  for (const session of state.sessions) add('session', '', session.hash, session);
  for (const [key, value] of state.loginChallenges) add('loginChallenge', '', key, value);
  for (const [key, value] of state.consumedProofs) add('consumedProof', '', key, value);
  for (const tenant of state.tenants) {
    const owner = tenant.namespace;
    add('tenant', '', owner, { subject: tenant.subject, sharing: tenant.broker.sharing !== undefined });
    for (const [key, value] of tenant.broker.keys) add('deviceKey', owner, key, value);
    for (const value of tenant.broker.hosts) add('host', owner, value.id, value);
    for (const value of tenant.broker.previews ?? []) add('preview', owner, value.hostId, value);
    for (const value of tenant.broker.bindings) add('binding', owner, value.agentId, value);
    for (const [key, value] of tenant.broker.creations) add('creation', owner, key, value);
    for (const value of tenant.broker.sharing?.grants ?? []) add('share', owner, JSON.stringify([value.hostId, value.subject]), value);
    for (const value of tenant.broker.sharing?.reservations ?? []) add('reservation', owner, value.key, value);
  }
  return records;
}
function decode(rows: StoredRecord[], auth: HostedAuthOptions): HostedRelayState {
  const kinds: RecordKind[] = ['sessionTitle', 'sessionTitleRevision', 'favoritesTree', 'sessionMigration', 'sessionStar', 'preview', 'securityEvent', 'session', 'tenant', 'deviceKey', 'host', 'binding', 'creation', 'share', 'reservation', 'loginChallenge', 'consumedProof'];
  if (rows.some(row => !kinds.includes(row.kind) || row.version !== 1 || typeof row.owner !== 'string' || typeof row.key !== 'string' || typeof row.value !== 'string')) throw new Error('Unsupported legacy Relay record kind or version.');
  const state = emptyRelayState(auth);
  for (const row of rows.filter(value => value.kind === 'tenant')) {
    const value = JSON.parse(row.value);
    if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.sharing !== 'boolean') throw new Error('Invalid legacy Relay tenant header.');
    state.tenants.push({ namespace: row.key, subject: value.subject,
      broker: { keys: [], hosts: [], bindings: [], creations: [], ...(value.sharing ? { sharing: { grants: [], reservations: [] } } : {}) } });
  }
  for (const row of rows) {
    if (row.version !== 1) throw new Error('Unsupported Relay record version.');
    const value = JSON.parse(row.value);
    const broker = state.tenants.find(tenant => tenant.namespace === row.owner)?.broker;
    if (row.owner && !broker && row.kind !== 'sessionStar' && row.kind !== 'sessionMigration' && row.kind !== 'favoritesTree') throw new Error('Relay record owner is missing.');
    switch (row.kind) {
      case 'tenant': break;
      case 'sessionTitleRevision': state.sessionTitleRevision = value; break;
      case 'sessionTitle': (state.sessionTitles ??= []).push(value); break;
      case 'sessionMigration': (state.sessionMigrations ??= []).push(value); break;
      case 'favoritesTree': (state.favoritesTrees ??= []).push(value); break;
      case 'sessionStar': (state.sessionStars ??= []).push(value); break;
      case 'securityEvent': (state.securityEvents ??= []).push(value); break;
      case 'session': state.sessions.push(value); break;
      case 'loginChallenge': state.loginChallenges.push([row.key, value]); break;
      case 'consumedProof': state.consumedProofs.push([row.key, value]); break;
      case 'deviceKey': broker!.keys.push([row.key, value]); break;
      case 'host': broker!.hosts.push(value); break;
      case 'preview': (broker!.previews ??= []).push(value); break;
      case 'binding': broker!.bindings.push(value); break;
      case 'creation': broker!.creations.push([row.key, value]); break;
      case 'share': if (!broker!.sharing) throw new Error('Relay sharing owner is missing.'); broker!.sharing.grants.push(value); break;
      case 'reservation': if (!broker!.sharing) throw new Error('Relay sharing owner is missing.'); broker!.sharing.reservations.push(value); break;
      default: throw new Error('Unsupported Relay record kind.');
    }
  }
  state.securityEvents?.sort((a, b) => a.at - b.at);
  const encoded = encodeLegacyRecords(state);
  if (encoded.size !== rows.length || rows.some(row => !encoded.has(recordId(row)))) throw new Error('Inconsistent Relay record identity.');
  return state;
}
