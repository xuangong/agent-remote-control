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
export const TEXT_GROUP_MAX_BYTES = 64 * 1024 * 1024;
export const TEXT_SEARCH_MAX_RESULTS = 50;
const REDACTED = '•••';

/** The bytes a document counts against its group: its text and its keys. */
export const textDocumentBytes = (document: Pick<TextDocument, 'scope' | 'key' | 'text'>): number =>
  utf8ByteLength(document.text) + utf8ByteLength(document.scope) + utf8ByteLength(document.key);

/** A private key block, up to its end or the end of the text. */
const KEY_LABEL = ['PRIV', 'ATE KEY'].join('');
const EDGE = '-'.repeat(5);
const PRIVATE_KEY_BLOCK = new RegExp(`${EDGE}BEGIN [A-Z0-9 ]*${KEY_LABEL}${EDGE}[\\s\\S]*?(?:${EDGE}END [A-Z0-9 ]*${KEY_LABEL}${EDGE}|$)`, 'g');
/**
 * The user name and password a URL can carry before its host. The scheme starts at a word boundary, so a long run of word
 * characters is scanned once rather than once from each of its characters.
 */
export const URL_USER_INFO = /\b(\w+:\/\/)[^\s/:@]+:[^\s/@]+@/g;
/** The value of an Authorization header's Bearer or Basic scheme: a word with a digit, so prose such as "basic understanding" stays. */
const AUTH_SCHEME = /\b(bearer|basic)(\s+)(?=[^\s"',;]*\d)[^\s"',;]{8,}/gi;
/** A field whose name says it holds a secret, and its value, quoted (spaces included) or up to the next space. */
const SECRET_FIELD = /\b((?:[A-Za-z0-9]+[_-])*(?:password|passwd|passphrase|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credentials?|auth))(["']?\s*[:=]\s*)("[^"\n]*"|'[^'\n]*'|[^\s"',;]+)/gi;
/** A run of letters, digits and `_+=-` long enough to be a key. */
const OPAQUE_RUN = /[A-Za-z0-9_+=-]{16,}/g;

/**
 * Whether a run looks like a generated key rather than a word, a name or a hash: 20 characters or more mixing upper case,
 * lower case and digits, or 16 or more of upper case and digits with a letter past F (so not upper-case hex).
 */
function opaqueKey(run: string): boolean {
  const upper = /[A-Z]/.test(run);
  const lower = /[a-z]/.test(run);
  const digit = /\d/.test(run);
  if (run.length >= 20 && upper && lower && digit) return true;
  return !lower && digit && /[G-Z]/.test(run);
}

/**
 * Replaces what looks like a credential before text reaches an index, so a search never finds one and a match never shows
 * one. The rules are by shape, not by vendor: key blocks, URL passwords, Authorization values, the values of fields
 * named like secrets, and opaque runs that read as generated keys. A field keeps its name, and a quoted value its quotes.
 */
export function redactCredentials(text: string): string {
  return text
    .replace(PRIVATE_KEY_BLOCK, REDACTED)
    .replace(URL_USER_INFO, `$1${REDACTED}@`)
    .replace(AUTH_SCHEME, `$1$2${REDACTED}`)
    .replace(SECRET_FIELD, (_match, name: string, separator: string, value: string) => {
      const quote = value[0] === '"' || value[0] === "'" ? value[0] : '';
      return `${name}${separator}${quote}${REDACTED}${quote}`;
    })
    .replace(OPAQUE_RUN, run => (opaqueKey(run) ? REDACTED : run));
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
