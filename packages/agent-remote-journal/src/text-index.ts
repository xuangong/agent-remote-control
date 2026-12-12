import { messageMatchesTerms, messageSearchTerms, messageSnippet, type MessageSearchSnippet } from '@orchardworks/agent-remote-protocol';

import { utf8ByteLength } from './utf8-size.js';

/**
 * A full-text index of short documents, kept incrementally: a document is put, replaced or removed on its own, and
 * nothing is ever rebuilt whole. The journal feeds it with the text of messages; any other owner of text (a whiteboard,
 * pages) can keep its own documents in another index of the same kind.
 *
 * - `group` is what a document's bytes count against. The index keeps each group within its byte budget by dropping the
 *   group's oldest documents, so one group never grows past its budget and never takes room from another.
 * - `scope` is the container a document belongs to (a session); the documents of a scope are removed together.
 * - `key` names the document inside its scope; putting the same scope and key again replaces it.
 */
export interface TextDocument {
  group: string;
  scope: string;
  key: string;
  /** When the document was written, in ms since the epoch; results come newest first, and the oldest are dropped first. */
  at: number;
  text: string;
}

/** One document that matches every term of a query, with a short excerpt around the first match. */
export interface TextMatch {
  scope: string;
  key: string;
  at: number;
  snippet: TextSnippet;
}

/** An excerpt of a document and the ranges of it that match a term, as `[start, end)` offsets in UTF-16 code units. */
export type TextSnippet = MessageSearchSnippet;

export interface TextIndex {
  put(document: TextDocument): void;
  remove(scope: string, key: string): void;
  /** Removes every document of one scope, and forgets that the scope was indexed. */
  removeScope(scope: string): void;
  /** Removes every document whose scope starts with `prefix`. */
  removePrefix(prefix: string): void;
  /** Whether every document of the scope was put; a scope that was never marked may hold only some of them. */
  indexed(scope: string): boolean;
  markIndexed(scope: string): void;
  /** The documents under `prefix` that contain every word of `query` (`messageSearchTerms`), newest first, at most `limit`. */
  search(prefix: string, query: string, limit: number): TextMatch[];
  /** The bytes a group holds, as the budget counts them. */
  groupBytes(group: string): number;
}

/** What one document keeps: longer text is cut, so the index stays a small fraction of what it indexes. */
export const TEXT_DOCUMENT_MAX_CHARS = 8 * 1024;
/** The budget of one group by default. */
export const TEXT_GROUP_MAX_BYTES = 32 * 1024 * 1024;
export const TEXT_SEARCH_MAX_RESULTS = 50;
const REDACTED = '•••';

/** The bytes a document counts against its group: its text and its keys. */
export const textDocumentBytes = (document: Pick<TextDocument, 'scope' | 'key' | 'text'>): number =>
  utf8ByteLength(document.text) + utf8ByteLength(document.scope) + utf8ByteLength(document.key);

/**
 * Secrets that people paste into a conversation. They are replaced before the text reaches an index, so a search never
 * finds a credential and a match never shows one. Each pattern keeps the name of the field and replaces its value.
 */
const CREDENTIAL_PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, REDACTED],
  [/(\w+:\/\/)[^\s/:@]+:[^\s/@]+@/g, `$1${REDACTED}@`],
  [/\b(bearer|basic)(\s+)[A-Za-z0-9._~+/=-]{12,}/gi, `$1$2${REDACTED}`],
  [/\b((?:[A-Za-z0-9]+[_-])*(?:password|passwd|passphrase|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credentials?|auth))(["']?\s*[:=]\s*)(["']?)[^\s"',;]{3,}\3/gi, `$1$2$3${REDACTED}$3`],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, REDACTED],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, REDACTED],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, REDACTED],
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, REDACTED],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, REDACTED],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, REDACTED],
];
/** A long run of letters and digits that mixes upper case, lower case and digits: a key rather than a word or a hash. */
const OPAQUE_TOKEN = /[A-Za-z0-9+/_-]{32,}={0,2}/g;

export function redactCredentials(text: string): string {
  let result = text;
  for (const [pattern, replacement] of CREDENTIAL_PATTERNS) result = result.replace(pattern, replacement);
  return result.replace(OPAQUE_TOKEN, token => (/[a-z]/.test(token) && /[A-Z]/.test(token) && /\d/.test(token) ? REDACTED : token));
}

/** Room past the cut for a credential that crosses it, so it is replaced whole before the cut. */
const CUT_MARGIN_CHARS = 1024;

/** The text an index keeps of a document: cut to `TEXT_DOCUMENT_MAX_CHARS`, credentials replaced. Only the start of a long text is read. */
export function searchableText(text: string): string {
  return redactCredentials(text.slice(0, TEXT_DOCUMENT_MAX_CHARS + CUT_MARGIN_CHARS)).slice(0, TEXT_DOCUMENT_MAX_CHARS);
}

/** Newest first; documents written at the same time keep the order of their scope and key, so a result list is stable. */
export function compareMatches(left: Pick<TextMatch, 'at' | 'scope' | 'key'>, right: Pick<TextMatch, 'at' | 'scope' | 'key'>): number {
  return right.at - left.at || (left.scope < right.scope ? -1 : left.scope > right.scope ? 1 : 0) || (left.key < right.key ? -1 : left.key > right.key ? 1 : 0);
}

export function clampSearchLimit(limit: number): number {
  return Number.isInteger(limit) ? Math.max(0, Math.min(limit, TEXT_SEARCH_MAX_RESULTS)) : TEXT_SEARCH_MAX_RESULTS;
}

interface StoredDocument extends TextDocument { bytes: number }

/** The index in memory: for tests and for a Relay without a database. It follows the same rules as the SQLite index. */
export class MemoryTextIndex implements TextIndex {
  private readonly documents = new Map<string, Map<string, StoredDocument>>();
  private readonly groups = new Map<string, number>();
  private readonly marked = new Set<string>();

  constructor(private readonly maxGroupBytes = TEXT_GROUP_MAX_BYTES) {}

  put(document: TextDocument): void {
    const text = searchableText(document.text);
    this.remove(document.scope, document.key);
    if (!text.trim()) return;
    const stored = { ...document, text, bytes: textDocumentBytes({ ...document, text }) };
    const scope = this.documents.get(document.scope) ?? this.documents.set(document.scope, new Map()).get(document.scope)!;
    scope.set(document.key, stored);
    this.groups.set(document.group, (this.groups.get(document.group) ?? 0) + stored.bytes);
    this.trim(document.group);
  }

  remove(scope: string, key: string): void {
    const documents = this.documents.get(scope);
    const existing = documents?.get(key);
    if (!documents || !existing) return;
    documents.delete(key);
    if (documents.size === 0) this.documents.delete(scope);
    this.groups.set(existing.group, (this.groups.get(existing.group) ?? 0) - existing.bytes);
  }

  removeScope(scope: string): void {
    for (const key of [...this.documents.get(scope)?.keys() ?? []]) this.remove(scope, key);
    this.marked.delete(scope);
  }

  removePrefix(prefix: string): void {
    for (const scope of [...this.documents.keys(), ...this.marked]) if (scope.startsWith(prefix)) this.removeScope(scope);
  }

  indexed(scope: string): boolean { return this.marked.has(scope); }
  markIndexed(scope: string): void { this.marked.add(scope); }
  groupBytes(group: string): number { return this.groups.get(group) ?? 0; }

  search(prefix: string, query: string, limit: number): TextMatch[] {
    const terms = messageSearchTerms(query);
    const count = clampSearchLimit(limit);
    if (!terms.length || !count) return [];
    const found: StoredDocument[] = [];
    for (const [scope, documents] of this.documents) {
      if (!scope.startsWith(prefix)) continue;
      for (const document of documents.values()) if (messageMatchesTerms(document.text, terms)) found.push(document);
    }
    return found.sort(compareMatches).slice(0, count)
      .map(({ scope, key, at, text }) => ({ scope, key, at, snippet: messageSnippet(text, terms) }));
  }

  private trim(group: string): void {
    while ((this.groups.get(group) ?? 0) > this.maxGroupBytes) {
      let oldest: StoredDocument | undefined;
      for (const documents of this.documents.values()) {
        for (const document of documents.values()) {
          if (document.group === group && (!oldest || compareMatches(document, oldest) > 0)) oldest = document;
        }
      }
      if (!oldest) return;
      this.remove(oldest.scope, oldest.key);
    }
  }
}
