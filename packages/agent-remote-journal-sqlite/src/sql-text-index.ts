import {
  clampSearchLimit, searchableText, TEXT_GROUP_MAX_BYTES, textDocumentBytes,
  type TextDocument, type TextIndex, type TextMatch,
} from '@orchardworks/agent-remote-journal';
import { messageSearchTerms, messageSnippet } from '@orchardworks/agent-remote-protocol';

import type { JournalSqlDatabase } from './sql-journal-store.js';

/** The key range of a prefix: every key from the prefix up to, not including, the prefix with its last character raised. */
export function keyPrefixRange(column: string, prefix: string): { where: string; params: string[] } {
  if (prefix === '') return { where: '1 = 1', params: [] };
  const end = prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);
  return { where: `${column} >= ? AND ${column} < ?`, params: [prefix, end] };
}

/** FTS5's trigram tokenizer matches any substring of three characters or more; shorter terms are matched with LIKE. */
const TRIGRAM = 3;
const TRIM_BATCH = 64;

const escapeLike = (term: string) => term.replace(/[\\%_]/g, character => `\\${character}`);
const phrase = (term: string) => `"${term.replaceAll('"', '""')}"`;

/**
 * A `TextIndex` in SQLite, in the same database and the same transactions as what it indexes. The documents are a plain
 * table, and an FTS5 table with the trigram tokenizer indexes their text as external content, so a document is added or
 * removed on its own and nothing is rebuilt. Where FTS5 is missing the same table is searched with LIKE, with the same results.
 * Node's `node:sqlite` and a Durable Object's SQLite both have FTS5.
 *
 * Tables, named after `name`: `<name>_docs` (one row a document), `<name>_fts` (the FTS5 index), `<name>_groups` (the
 * bytes of each group) and `<name>_scopes` (the scopes indexed whole). Every table is created when missing, so a database
 * written before the index existed opens as it is.
 */
export class SqlTextIndex implements TextIndex {
  /** Whether the FTS5 table exists; without it every term is matched with LIKE. */
  readonly fullText: boolean;
  private readonly docs: string;
  private readonly fts: string;
  private readonly groups: string;
  private readonly scopes: string;
  private readonly maxGroupBytes: number;

  constructor(private readonly db: JournalSqlDatabase, options: { name: string; maxGroupBytes?: number; fullText?: boolean }) {
    if (!/^[a-z][a-z0-9_]*$/.test(options.name)) throw new RangeError('A text index name is lower-case letters, digits and underscores.');
    this.maxGroupBytes = options.maxGroupBytes ?? TEXT_GROUP_MAX_BYTES;
    if (!Number.isInteger(this.maxGroupBytes) || this.maxGroupBytes < 1) throw new RangeError('The byte budget of a text group must be a positive integer.');
    this.docs = `${options.name}_docs`; this.fts = `${options.name}_fts`; this.groups = `${options.name}_groups`; this.scopes = `${options.name}_scopes`;
    db.transaction(() => {
      db.run(`CREATE TABLE IF NOT EXISTS ${this.docs} (
        id INTEGER PRIMARY KEY, grp TEXT NOT NULL, scope TEXT NOT NULL, key TEXT NOT NULL, at INTEGER NOT NULL, bytes INTEGER NOT NULL, text TEXT NOT NULL,
        UNIQUE (scope, key))`);
      db.run(`CREATE INDEX IF NOT EXISTS ${this.docs}_age ON ${this.docs} (grp, at)`);
      db.run(`CREATE TABLE IF NOT EXISTS ${this.groups} (grp TEXT PRIMARY KEY, bytes INTEGER NOT NULL)`);
      db.run(`CREATE TABLE IF NOT EXISTS ${this.scopes} (scope TEXT PRIMARY KEY) WITHOUT ROWID`);
    });
    this.fullText = options.fullText !== false && this.createFullText();
  }

  /** Creates the FTS5 table when SQLite has FTS5; a table created over documents already stored is filled from them once. */
  private createFullText(): boolean {
    const existed = this.db.all<{ n: number }>(`SELECT count(*) AS n FROM sqlite_master WHERE name = ?`, this.fts)[0]!.n > 0;
    if (existed) return true;
    try {
      this.db.transaction(() => {
        this.db.run(`CREATE VIRTUAL TABLE ${this.fts} USING fts5(text, content='${this.docs}', content_rowid='id', tokenize='trigram')`);
        this.db.run(`INSERT INTO ${this.fts} (${this.fts}) VALUES ('rebuild')`);
      });
      return true;
    } catch {
      return false;
    }
  }

  put(document: TextDocument): void {
    const text = searchableText(document.text);
    this.remove(document.scope, document.key);
    if (!text.trim()) return;
    const bytes = textDocumentBytes({ ...document, text });
    this.db.run(`INSERT INTO ${this.docs} (grp, scope, key, at, bytes, text) VALUES (?, ?, ?, ?, ?, ?)`,
      document.group, document.scope, document.key, Math.round(document.at), bytes, text);
    if (this.fullText) {
      const [row] = this.db.all<{ id: number }>(`SELECT id FROM ${this.docs} WHERE scope = ? AND key = ?`, document.scope, document.key);
      this.db.run(`INSERT INTO ${this.fts} (rowid, text) VALUES (?, ?)`, row!.id, text);
    }
    this.addBytes(document.group, bytes);
    this.trim(document.group);
  }

  remove(scope: string, key: string): void {
    this.removeRows(this.db.all(`SELECT id, grp, bytes, text FROM ${this.docs} WHERE scope = ? AND key = ?`, scope, key));
  }

  removeScope(scope: string): void {
    this.removeRows(this.db.all(`SELECT id, grp, bytes, text FROM ${this.docs} WHERE scope = ?`, scope));
    this.db.run(`DELETE FROM ${this.scopes} WHERE scope = ?`, scope);
  }

  removePrefix(prefix: string): void {
    const docs = keyPrefixRange('scope', prefix);
    this.removeRows(this.db.all(`SELECT id, grp, bytes, text FROM ${this.docs} WHERE ${docs.where}`, ...docs.params));
    this.db.run(`DELETE FROM ${this.scopes} WHERE ${docs.where}`, ...docs.params);
  }

  indexed(scope: string): boolean {
    return this.db.all(`SELECT 1 AS found FROM ${this.scopes} WHERE scope = ?`, scope).length > 0;
  }

  markIndexed(scope: string): void {
    this.db.run(`INSERT INTO ${this.scopes} (scope) VALUES (?) ON CONFLICT (scope) DO NOTHING`, scope);
  }

  /** The scopes under `prefix` the index holds whole. */
  indexedScopes(prefix: string): Set<string> {
    const range = keyPrefixRange('scope', prefix);
    return new Set(this.db.all<{ scope: string }>(`SELECT scope FROM ${this.scopes} WHERE ${range.where}`, ...range.params).map(row => row.scope));
  }

  groupBytes(group: string): number {
    return this.db.all<{ bytes: number }>(`SELECT bytes FROM ${this.groups} WHERE grp = ?`, group)[0]?.bytes ?? 0;
  }

  search(prefix: string, query: string, limit: number): TextMatch[] {
    const terms = messageSearchTerms(query);
    const count = clampSearchLimit(limit);
    if (!terms.length || !count) return [];
    const range = keyPrefixRange('d.scope', prefix);
    const conditions = [range.where];
    const params: Array<string | number> = [...range.params];
    const indexed = this.fullText ? terms.filter(term => [...term].length >= TRIGRAM) : [];
    if (indexed.length) {
      conditions.push(`d.id IN (SELECT rowid FROM ${this.fts} WHERE ${this.fts} MATCH ?)`);
      params.push(indexed.map(phrase).join(' AND '));
    }
    for (const term of terms) {
      if (indexed.includes(term)) continue;
      conditions.push(`d.text LIKE ? ESCAPE '\\'`);
      params.push(`%${escapeLike(term)}%`);
    }
    return this.db.all<{ scope: string; key: string; at: number; text: string }>(
      `SELECT d.scope, d.key, d.at, d.text FROM ${this.docs} d WHERE ${conditions.join(' AND ')} ORDER BY d.at DESC, d.scope, d.key LIMIT ?`, ...params, count)
      .map(row => ({ scope: row.scope, key: row.key, at: row.at, snippet: messageSnippet(row.text, terms) }));
  }

  private removeRows(rows: Array<Record<string, unknown>>): void {
    for (const row of rows as Array<{ id: number; grp: string; bytes: number; text: string }>) {
      if (this.fullText) this.db.run(`INSERT INTO ${this.fts} (${this.fts}, rowid, text) VALUES ('delete', ?, ?)`, row.id, row.text);
      this.db.run(`DELETE FROM ${this.docs} WHERE id = ?`, row.id);
      this.addBytes(row.grp, -row.bytes);
    }
  }

  private addBytes(group: string, bytes: number): void {
    this.db.run(`INSERT INTO ${this.groups} (grp, bytes) VALUES (?, ?) ON CONFLICT (grp) DO UPDATE SET bytes = bytes + excluded.bytes`, group, bytes);
    this.db.run(`DELETE FROM ${this.groups} WHERE grp = ? AND bytes <= 0`, group);
  }

  /** Drops the group's oldest documents until it fits its budget. */
  private trim(group: string): void {
    while (this.groupBytes(group) > this.maxGroupBytes) {
      const oldest = this.db.all(`SELECT id, grp, bytes, text FROM ${this.docs} WHERE grp = ? ORDER BY at, scope DESC, key DESC LIMIT ?`, group, TRIM_BATCH);
      if (!oldest.length) return;
      let excess = this.groupBytes(group) - this.maxGroupBytes;
      const drop: typeof oldest = [];
      for (const row of oldest) { if (excess <= 0) break; drop.push(row); excess -= Number(row.bytes); }
      this.removeRows(drop);
    }
  }
}
