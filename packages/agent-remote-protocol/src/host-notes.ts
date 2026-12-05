/**
 * A Host's environment note: free text the owner keeps for one computer (where the repos are, which agent fits, how much it can carry)
 * so that people and bots choose an agent and a folder well. It is information only; it never grants permission or changes an approval.
 *
 * Contract: pure functions over a `HostNoteRecord`, the account-owned history of the note. The record holds the last
 * `HOST_NOTE_HISTORY` edits, oldest first; the last one is the current note, and an empty last edit means no note. Versions only rise and
 * are never reused, so a restore names the version it copies. Every edit says who made it (the person, or a bot with its id and name), when,
 * and why. Text is at most `HOST_NOTE_LIMIT` characters. Nothing here mutates its input; the write scan for credentials and injected
 * instructions is `scanWrite('host-note' | 'host-note-person', text)` in `write-scan.ts` and is applied by whoever writes.
 */
export const HOST_NOTE_LIMIT = 2000;
export const HOST_NOTE_HISTORY = 20;
export const HOST_NOTE_WHY_LIMIT = 200;
/** `list_hosts` shows this much of a note; `read_host` shows all of it. */
export const HOST_NOTE_LIST_LIMIT = 500;

export type HostNoteAuthor = { kind: 'person' } | { kind: 'bot'; id: string; name: string };
export interface HostNoteEdit {
  version: number;
  at: number;
  by: HostNoteAuthor;
  /** Absent for the person's plain edits; bots always give one. */
  why?: string;
  /** The version this edit copied back, for a restore. */
  restoredFrom?: number;
  /** Empty means the note was cleared. */
  text: string;
}
export interface HostNoteRecord { edits: HostNoteEdit[] }
export interface CurrentHostNote { text: string; version: number; at: number; by: HostNoteAuthor; why?: string; restoredFrom?: number }

export type HostNoteResult<T> = ({ ok: true } & T) | { ok: false; message: string };

const refuse = (message: string) => ({ ok: false as const, message });
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** The text as it is stored: line ends unified, edges trimmed. Empty text is valid and clears the note. */
export function normalizeHostNote(value: unknown): HostNoteResult<{ text: string }> {
  if (typeof value !== 'string') return refuse('The note is text.');
  if (FORBIDDEN_CONTROL.test(value)) return refuse('The note may not contain control characters.');
  const text = value.replace(/\r\n?/g, '\n').trim();
  if ([...text].length > HOST_NOTE_LIMIT) return refuse(`A note is at most ${HOST_NOTE_LIMIT} characters; this one has ${[...text].length}. Shorten it.`);
  return { ok: true, text };
}

export function currentHostNote(record: HostNoteRecord | undefined): CurrentHostNote | undefined {
  const last = record?.edits.at(-1);
  if (!last || last.text === '') return undefined;
  const { text, version, at, by, why, restoredFrom } = last;
  return { text, version, at, by, ...(why !== undefined ? { why } : {}), ...(restoredFrom !== undefined ? { restoredFrom } : {}) };
}

const append = (record: HostNoteRecord | undefined, edit: Omit<HostNoteEdit, 'version'>): HostNoteRecord => {
  const version = (record?.edits.at(-1)?.version ?? 0) + 1;
  return { edits: [...(record?.edits ?? []), { version, ...edit }].slice(-HOST_NOTE_HISTORY) };
};
const cleanWhy = (why: string | undefined): HostNoteResult<{ why?: string }> => {
  const text = why?.replace(/\s+/g, ' ').trim();
  if (text && [...text].length > HOST_NOTE_WHY_LIMIT) return refuse(`The reason is at most ${HOST_NOTE_WHY_LIMIT} characters.`);
  return { ok: true, ...(text ? { why: text } : {}) };
};

/** Replaces the note. The same text as now records nothing (`unchanged`). */
export function editHostNote(record: HostNoteRecord | undefined, change: { text: string; by: HostNoteAuthor; at: number; why?: string }): HostNoteResult<{ record: HostNoteRecord; unchanged?: true }> {
  const text = normalizeHostNote(change.text);
  if (!text.ok) return text;
  const why = cleanWhy(change.why);
  if (!why.ok) return why;
  if ((record?.edits.at(-1)?.text ?? '') === text.text) return { ok: true, record: record ?? { edits: [] }, unchanged: true };
  return { ok: true, record: append(record, { at: change.at, by: change.by, text: text.text, ...(why.why ? { why: why.why } : {}) }) };
}

/** Writes the text of an earlier version still in the history as a new edit by the restorer. */
export function restoreHostNote(record: HostNoteRecord | undefined, change: { version: number; by: HostNoteAuthor; at: number }): HostNoteResult<{ record: HostNoteRecord }> {
  const source = record?.edits.find(edit => edit.version === change.version);
  if (!record || !source) return refuse('That version is no longer in the history.');
  return { ok: true, record: append(record, { at: change.at, by: change.by, text: source.text, restoredFrom: source.version }) };
}

/** The note as `list_hosts` shows it: cut at the list limit, saying so. */
export function listedHostNote(record: HostNoteRecord | undefined): { text: string; truncated?: true } | undefined {
  const note = currentHostNote(record);
  if (!note) return undefined;
  const characters = [...note.text];
  return characters.length > HOST_NOTE_LIST_LIMIT ? { text: characters.slice(0, HOST_NOTE_LIST_LIMIT).join(''), truncated: true } : { text: note.text };
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const validAuthor = (value: unknown): boolean => isObject(value) && (value.kind === 'person' ? Object.keys(value).length === 1
  : value.kind === 'bot' && typeof value.id === 'string' && value.id.length >= 1 && value.id.length <= 128 && typeof value.name === 'string' && value.name.length >= 1 && value.name.length <= 128);
/** Whether saved state holds a well-formed record: bounded, rising versions, every text within the limit. */
export function validHostNoteRecord(value: unknown): value is HostNoteRecord {
  if (!isObject(value) || !Array.isArray(value.edits) || value.edits.length < 1 || value.edits.length > HOST_NOTE_HISTORY) return false;
  let previous = 0;
  return value.edits.every(edit => {
    if (!isObject(edit) || !Number.isSafeInteger(edit.version) || (edit.version as number) <= previous) return false;
    previous = edit.version as number;
    return typeof edit.at === 'number' && Number.isFinite(edit.at) && edit.at >= 0 && validAuthor(edit.by) && typeof edit.text === 'string' && [...edit.text].length <= HOST_NOTE_LIMIT
      && (edit.why === undefined || typeof edit.why === 'string' && [...edit.why].length <= HOST_NOTE_WHY_LIMIT)
      && (edit.restoredFrom === undefined || Number.isSafeInteger(edit.restoredFrom));
  });
}
