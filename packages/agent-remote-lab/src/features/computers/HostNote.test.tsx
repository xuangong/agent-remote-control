import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { HOST_NOTE_LIMIT, type CurrentHostNote, type HostNoteEdit } from '@orchardworks/agent-remote-protocol';
import { render } from '../../test/setup.js';
import type { HostNoteDetail, RemoteHost } from '../../kernel/remote-host.js';
import { DirectoryError } from '../../kernel/directory-client.js';
import { HostNote, type HostNoteService } from './HostNote.js';

const person = { kind: 'person' as const };
const chief = { kind: 'bot' as const, id: 'b_' + '1'.repeat(32), name: 'Chief' };
const edit = (version: number, text: string, by: HostNoteEdit['by'] = person, extra: Partial<HostNoteEdit> = {}): HostNoteEdit => ({ version, at: Date.UTC(2026, 11, 4, 9, version), by, text, ...extra });
const current = (value: HostNoteEdit): CurrentHostNote => ({ text: value.text, version: value.version, at: value.at, by: value.by, ...(value.why ? { why: value.why } : {}) });
const owner: RemoteHost = { id: 'h1', name: 'homelab', online: true, access: 'owner', note: current(edit(2, 'Node here is v18.', chief, { why: 'the build failed' })) };
const detail = (history: HostNoteEdit[], canEdit = true): HostNoteDetail => ({ note: history[0]?.text ? current(history[0]) : null, canEdit, limit: HOST_NOTE_LIMIT, ...(canEdit ? { history } : {}) });
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const type = async (area: HTMLTextAreaElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, value);
  area.dispatchEvent(new Event('input', { bubbles: true }));
});
const button = (container: HTMLElement, name: string) => [...container.querySelectorAll('button')].find(item => item.textContent === name || item.getAttribute('aria-label') === name) as HTMLButtonElement;
const service = (history: HostNoteEdit[] = [edit(2, 'Node here is v18.', chief, { why: 'the build failed' }), edit(1, 'Use Claude.')]): { hostNote: ReturnType<typeof vi.fn>; setHostNote: ReturnType<typeof vi.fn>; restoreHostNote: ReturnType<typeof vi.fn> } & Required<HostNoteService> => ({
  hostNote: vi.fn(async () => detail(history)), setHostNote: vi.fn(async () => detail(history)), restoreHostNote: vi.fn(async () => detail(history)),
}) as never;

it('shows the note with who last edited it and why, a recipient reading the same text with no way to change it', async () => {
  const container = await render(<HostNote host={owner} service={service()} onSaved={vi.fn()} />);
  expect(container.textContent).toContain('Node here is v18.');
  expect(container.textContent).toContain('Last edited by Chief (bot)');
  expect(container.textContent).toContain('Reason: the build failed');
  expect(button(container, 'Edit')).toBeTruthy();
  const lent = await render(<HostNote host={{ ...owner, access: 'shared' }} service={service()} onSaved={vi.fn()} />);
  expect(lent.textContent).toContain('Node here is v18.');
  expect(lent.querySelector('button')).toBeNull();
  expect(lent.textContent).not.toContain('History');
});

it('says there is no note, and offers the owner to add one', async () => {
  const bare: RemoteHost = { id: 'h1', name: 'homelab', online: true, access: 'owner' };
  const container = await render(<HostNote host={bare} service={service()} onSaved={vi.fn()} />);
  expect(container.textContent).toContain('No note yet.');
  expect(button(container, 'Add a note')).toBeTruthy();
  const lent = await render(<HostNote host={{ ...bare, access: 'shared' }} service={service()} onSaved={vi.fn()} />);
  expect(lent.textContent).toContain('The owner has not written a note');
});

it('edits in place with a character count: Save sends the text and refreshes the list, Cancel leaves the note alone', async () => {
  const api = service(), onSaved = vi.fn();
  const container = await render(<HostNote host={owner} service={api} onSaved={onSaved} />);
  await act(async () => button(container, 'Edit').click());
  const area = container.querySelector('textarea')!;
  expect(area.value).toBe('Node here is v18.');
  expect(container.textContent).toContain(`17 / ${HOST_NOTE_LIMIT}`);
  await type(area, 'Node is v22 now.');
  expect(container.textContent).toContain(`16 / ${HOST_NOTE_LIMIT}`);
  await act(async () => button(container, 'Cancel').click());
  expect(container.querySelector('textarea')).toBeNull();
  expect(api.setHostNote).not.toHaveBeenCalled();
  await act(async () => button(container, 'Edit').click());
  await type(container.querySelector('textarea')!, 'Node is v22 now.');
  await act(async () => button(container, 'Save').click()); await settle();
  expect(api.setHostNote).toHaveBeenCalledWith('h1', 'Node is v22 now.');
  expect(onSaved).toHaveBeenCalledTimes(1);
  expect(container.querySelector('textarea')).toBeNull();
});

it('counts characters, not bytes, and stops a note over the limit from being saved, saying by how much', async () => {
  const api = service();
  const container = await render(<HostNote host={owner} service={api} onSaved={vi.fn()} />);
  await act(async () => button(container, 'Edit').click());
  await type(container.querySelector('textarea')!, '中'.repeat(HOST_NOTE_LIMIT));
  expect(button(container, 'Save').disabled).toBe(false);
  await type(container.querySelector('textarea')!, '中'.repeat(HOST_NOTE_LIMIT + 5));
  expect(button(container, 'Save').disabled).toBe(true);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(`The note is ${HOST_NOTE_LIMIT + 5} characters; the limit is ${HOST_NOTE_LIMIT}. Shorten it to save.`);
  expect(api.setHostNote).not.toHaveBeenCalled();
});

it('keeps the editor open with the Relay\'s reason when a save is refused, and says who may change it on a forbidden save', async () => {
  const api = service();
  api.setHostNote.mockRejectedValueOnce(new DirectoryError('Not saved: it contains something shaped like a credential (a key, token or password).', 'invalid_request', 400));
  const container = await render(<HostNote host={owner} service={api} onSaved={vi.fn()} />);
  await act(async () => button(container, 'Edit').click());
  await type(container.querySelector('textarea')!, 'changed');
  await act(async () => button(container, 'Save').click()); await settle();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('The note was not saved: Not saved: it contains something shaped like a credential (a key, token or password).');
  expect(container.querySelector('textarea')!.value).toBe('changed');
  api.setHostNote.mockRejectedValueOnce(new DirectoryError('no', 'owner_required', 403));
  await act(async () => button(container, 'Save').click()); await settle();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Only the owner of this computer can change its note.');
  api.setHostNote.mockRejectedValueOnce(new Error('offline'));
  await act(async () => button(container, 'Save').click()); await settle();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('The note could not be saved. Try again.');
});

it('shows the history newest first with author, time and reason, and restores an earlier version, never offering the current one', async () => {
  const history = [edit(3, 'Node is v22 now.', person, { restoredFrom: undefined }), edit(2, 'Node here is v18.', chief, { why: 'the build failed' }), edit(1, 'Use Claude.')];
  const api = service(history);
  const onSaved = vi.fn();
  const container = await render(<HostNote host={{ ...owner, note: current(history[0]!) }} service={api} onSaved={onSaved} />);
  await act(async () => button(container, 'History').click()); await settle();
  expect(api.hostNote).toHaveBeenCalledWith('h1');
  const rows = [...container.querySelectorAll('.lab-host-note-version')];
  expect(rows.map(row => row.querySelector('strong')?.textContent)).toEqual(['Version 3', 'Version 2', 'Version 1']);
  expect(rows[0]!.textContent).toContain('Current');
  expect(rows[0]!.querySelector('button')).toBeNull();
  expect(rows[1]!.textContent).toContain('Chief (bot)');
  expect(rows[1]!.textContent).toContain('Reason: the build failed');
  expect(rows[1]!.textContent).toContain('Node here is v18.');
  await act(async () => button(container, 'Restore version 1').click()); await settle();
  expect(api.restoreHostNote).toHaveBeenCalledWith('h1', 1);
  expect(onSaved).toHaveBeenCalledTimes(1);
  await act(async () => button(container, 'Hide history').click());
  expect(container.querySelector('.lab-host-note-version')).toBeNull();
});

it('words a clearing edit and a restore in the history, and says when the history cannot be loaded', async () => {
  const history = [edit(3, '', person), edit(2, 'Use Claude.', person, { restoredFrom: 1 }), edit(1, 'Use Claude.')];
  const api = service(history);
  const container = await render(<HostNote host={{ ...owner, note: undefined }} service={api} onSaved={vi.fn()} />);
  await act(async () => button(container, 'History').click()); await settle();
  const text = [...container.querySelectorAll('.lab-host-note-version')].map(row => row.textContent).join('|');
  expect(text).toContain('Cleared the note');
  expect(text).toContain('Restored from version 1');
  const failing = service(); failing.hostNote.mockRejectedValueOnce(new Error('offline'));
  const broken = await render(<HostNote host={owner} service={failing} onSaved={vi.fn()} />);
  await act(async () => button(broken, 'History').click()); await settle();
  expect(broken.querySelector('[role="alert"]')?.textContent).toBe('The history could not be loaded.');
});

it('follows the Host list when a bot writes a newer note while the history is open', async () => {
  const history = [edit(2, 'Node here is v18.', chief, { why: 'the build failed' }), edit(1, 'Use Claude.')];
  const api = service(history);
  const container = await render(<HostNote host={owner} service={api} onSaved={vi.fn()} />);
  await act(async () => button(container, 'History').click()); await settle();
  expect(container.querySelectorAll('.lab-host-note-version')).toHaveLength(2);
  const next = [edit(3, 'Node is v22 now.', chief, { why: 'upgraded' }), ...history];
  api.hostNote.mockResolvedValue(detail(next));
  const view = await render(<HostNote host={{ ...owner, note: current(next[0]!) }} service={api} onSaved={vi.fn()} />);
  await act(async () => button(view, 'History').click()); await settle();
  expect(view.querySelectorAll('.lab-host-note-version')).toHaveLength(3);
});

it('has no editor and no history when the service does not offer them', async () => {
  const container = await render(<HostNote host={owner} service={{}} onSaved={vi.fn()} />);
  expect(container.textContent).toContain('Node here is v18.');
  expect(container.querySelector('button')).toBeNull();
});
