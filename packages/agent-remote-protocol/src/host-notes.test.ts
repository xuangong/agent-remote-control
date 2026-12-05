import { describe, expect, it } from 'vitest';
import {
  HOST_NOTE_HISTORY, HOST_NOTE_LIMIT, HOST_NOTE_LIST_LIMIT, currentHostNote, editHostNote, listedHostNote, normalizeHostNote, restoreHostNote, validHostNoteRecord,
  type HostNoteAuthor, type HostNoteRecord,
} from './host-notes.js';

const person: HostNoteAuthor = { kind: 'person' };
const bot: HostNoteAuthor = { kind: 'bot', id: 'b_' + '1'.repeat(32), name: 'Chief' };
const edit = (record: HostNoteRecord | undefined, text: string, by: HostNoteAuthor = person, at = 1000, why?: string) => {
  const result = editHostNote(record, { text, by, at, ...(why ? { why } : {}) });
  if (!result.ok) throw new Error(result.message);
  return result.record;
};

describe('normalizeHostNote', () => {
  it('keeps text, unifies line ends and trims the edges', () => {
    expect(normalizeHostNote('  Front-end repos under ~/work.\r\nUse Claude.\n\n ')).toEqual({ ok: true, text: 'Front-end repos under ~/work.\nUse Claude.' });
  });
  it('accepts the limit and refuses one character more, saying the limit', () => {
    expect(normalizeHostNote('x'.repeat(HOST_NOTE_LIMIT))).toMatchObject({ ok: true });
    const over = normalizeHostNote('x'.repeat(HOST_NOTE_LIMIT + 1));
    expect(over).toEqual({ ok: false, message: expect.stringContaining(String(HOST_NOTE_LIMIT)) });
  });
  it('measures characters, not bytes', () => {
    expect(normalizeHostNote('中'.repeat(HOST_NOTE_LIMIT))).toMatchObject({ ok: true });
  });
  it('refuses what is not text and control characters other than tab and newline', () => {
    expect(normalizeHostNote(42)).toMatchObject({ ok: false });
    expect(normalizeHostNote('a\u0007b')).toMatchObject({ ok: false });
    expect(normalizeHostNote('a\tb\nc')).toEqual({ ok: true, text: 'a\tb\nc' });
  });
  it('treats empty text as clearing the note', () => {
    expect(normalizeHostNote('  \n ')).toEqual({ ok: true, text: '' });
  });
});

describe('editHostNote', () => {
  it('makes the first edit the current note with its author, time and why', () => {
    const record = edit(undefined, 'Use Claude here.', bot, 5000, 'learned from a failed run');
    expect(currentHostNote(record)).toEqual({ text: 'Use Claude here.', version: 1, at: 5000, by: bot, why: 'learned from a failed run' });
    expect(record.edits).toHaveLength(1);
  });
  it('keeps every edit, newest last, each with its own version, author and time', () => {
    let record = edit(undefined, 'one', person, 1);
    record = edit(record, 'two', bot, 2, 'lesson');
    expect(record.edits.map(item => [item.version, item.text, item.by.kind, item.at])).toEqual([[1, 'one', 'person', 1], [2, 'two', 'bot', 2]]);
    expect(currentHostNote(record)?.text).toBe('two');
  });
  it('keeps only the last 20 edits and still counts versions upward', () => {
    let record: HostNoteRecord | undefined;
    for (let index = 1; index <= HOST_NOTE_HISTORY + 5; index++) record = edit(record, `note ${index}`, person, index);
    expect(record!.edits).toHaveLength(HOST_NOTE_HISTORY);
    expect(record!.edits[0]!.version).toBe(6);
    expect(currentHostNote(record)).toMatchObject({ version: HOST_NOTE_HISTORY + 5, text: `note ${HOST_NOTE_HISTORY + 5}` });
  });
  it('does not mutate the record it was given', () => {
    const before = edit(undefined, 'one');
    const snapshot = structuredClone(before);
    edit(before, 'two');
    expect(before).toEqual(snapshot);
  });
  it('refuses text over the limit without recording anything', () => {
    expect(editHostNote(undefined, { text: 'x'.repeat(HOST_NOTE_LIMIT + 1), by: person, at: 1 })).toMatchObject({ ok: false });
  });
  it('does not record a second identical text as a new edit', () => {
    const first = edit(undefined, 'same');
    const result = editHostNote(first, { text: 'same', by: bot, at: 9, why: 'again' });
    expect(result).toEqual({ ok: true, record: first, unchanged: true });
  });
  it('records clearing as an edit and reads it as no note', () => {
    const record = edit(edit(undefined, 'one'), '');
    expect(currentHostNote(record)).toBeUndefined();
    expect(record.edits).toHaveLength(2);
  });
  it('limits the why and requires text for it', () => {
    expect(editHostNote(undefined, { text: 'a', by: person, at: 1, why: 'x'.repeat(300) })).toMatchObject({ ok: false });
  });
});

describe('restoreHostNote', () => {
  it('writes an earlier version as a new edit by the restorer, naming the version it came from', () => {
    let record = edit(undefined, 'first', person, 1);
    record = edit(record, 'second', bot, 2, 'lesson');
    const result = restoreHostNote(record, { version: 1, by: person, at: 3 });
    if (!result.ok) throw new Error(result.message);
    expect(currentHostNote(result.record)).toMatchObject({ text: 'first', version: 3, by: person, restoredFrom: 1 });
    expect(result.record.edits.map(item => item.text)).toEqual(['first', 'second', 'first']);
  });
  it('refuses a version that is gone or never existed', () => {
    const record = edit(undefined, 'only');
    expect(restoreHostNote(record, { version: 7, by: person, at: 2 })).toMatchObject({ ok: false });
    expect(restoreHostNote(undefined, { version: 1, by: person, at: 2 })).toMatchObject({ ok: false });
  });
});

describe('listedHostNote', () => {
  it('shows a short note whole', () => {
    expect(listedHostNote(edit(undefined, 'short'))).toEqual({ text: 'short' });
  });
  it('cuts a long note at the list limit and says so', () => {
    const listed = listedHostNote(edit(undefined, 'y'.repeat(HOST_NOTE_LIST_LIMIT + 50)));
    expect(listed).toEqual({ text: 'y'.repeat(HOST_NOTE_LIST_LIMIT), truncated: true });
  });
  it('is absent when there is no note', () => {
    expect(listedHostNote(undefined)).toBeUndefined();
    expect(listedHostNote(edit(edit(undefined, 'x'), ''))).toBeUndefined();
  });
});

describe('validHostNoteRecord', () => {
  it('accepts what editing makes', () => {
    expect(validHostNoteRecord(edit(edit(undefined, 'a', bot, 1, 'why'), 'b'))).toBe(true);
  });
  it.each([
    ['not an object', 7],
    ['no edits', { edits: [] }],
    ['too many edits', { edits: Array.from({ length: HOST_NOTE_HISTORY + 1 }, (_, index) => ({ version: index + 1, at: 1, by: { kind: 'person' }, text: 'x' })) }],
    ['text over the limit', { edits: [{ version: 1, at: 1, by: { kind: 'person' }, text: 'x'.repeat(HOST_NOTE_LIMIT + 1) }] }],
    ['versions not rising', { edits: [{ version: 2, at: 1, by: { kind: 'person' }, text: 'a' }, { version: 2, at: 1, by: { kind: 'person' }, text: 'b' }] }],
    ['a bot without a name', { edits: [{ version: 1, at: 1, by: { kind: 'bot', id: 'b' }, text: 'a' }] }],
    ['an unknown author', { edits: [{ version: 1, at: 1, by: { kind: 'robot' }, text: 'a' }] }],
  ])('rejects %s', (_label, value) => expect(validHostNoteRecord(value)).toBe(false));
});
