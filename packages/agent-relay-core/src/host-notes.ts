/**
 * The Relay's store of Host environment notes: account-owned text kept on the Host record, next to its custom name.
 *
 * Contract: `read` is the current note; `history` the kept edits, newest first. `write` and `restore` check the text (limit, then the
 * write scan: a bot's text with every rule, the person's with the credential rule), save the Host's record before the in-memory Host
 * changes, and answer the current note and whether anything changed. A refusal is a `BrokerError` whose message says why in the writer's
 * words. A Controller's registration never touches a note (`host-session`). Who may call is the route's or the tool's decision; this
 * module does not know owners or recipients.
 *
 * Ports: brokerState (the commit of saved state), now.
 */
import { currentHostNote, editHostNote, restoreHostNote, scanWrite, type CurrentHostNote, type HostNoteAuthor, type HostNoteEdit, type HostNoteRecord } from '@orchardworks/agent-remote-protocol';
import { BrokerError, type Host } from './broker-types.js';
import type { BrokerState } from './broker-state.js';

export interface HostNotesPorts { brokerState: BrokerState; now: () => number }
export interface HostNoteWrite { changed: boolean; note: CurrentHostNote | undefined }
export interface HostNotes {
  read(host: Host): CurrentHostNote | undefined;
  history(host: Host): HostNoteEdit[];
  write(host: Host, change: { text: string; by: HostNoteAuthor; why?: string }): Promise<HostNoteWrite>;
  restore(host: Host, change: { version: number; by: HostNoteAuthor }): Promise<HostNoteWrite>;
}

const refused = (message: string) => new BrokerError(400, 'invalid_request', message);
const scanned = (by: HostNoteAuthor, text: string) => {
  const verdict = scanWrite(by.kind === 'bot' ? 'host-note' : 'host-note-person', text);
  if (!verdict.ok) throw refused(verdict.reason);
};

export function createHostNotes({ brokerState, now }: HostNotesPorts): HostNotes {
  const save = async (host: Host, next: HostNoteRecord): Promise<void> => {
    await brokerState.commit(draft => {
      brokerState.assertHostCurrent(host);
      const saved = draft.hosts.find(value => value.id === host.id);
      if (!saved) throw new BrokerError(404, 'host_not_found', 'The Remote Host is unknown.');
      saved.note = structuredClone(next);
      return { value: undefined, publish() { host.note = next; } };
    });
  };
  return {
    read: host => currentHostNote(host.note),
    history: host => [...(host.note?.edits ?? [])].reverse(),
    async write(host, change) {
      const result = editHostNote(host.note, { text: change.text, by: change.by, at: now(), ...(change.why !== undefined ? { why: change.why } : {}) });
      if (!result.ok) throw refused(result.message);
      if (result.unchanged) return { changed: false, note: currentHostNote(host.note) };
      scanned(change.by, result.record.edits.at(-1)!.text);
      await save(host, result.record);
      return { changed: true, note: currentHostNote(host.note) };
    },
    async restore(host, change) {
      const result = restoreHostNote(host.note, { version: change.version, by: change.by, at: now() });
      if (!result.ok) throw new BrokerError(404, 'note_version_not_found', result.message);
      scanned(change.by, result.record.edits.at(-1)!.text);
      await save(host, result.record);
      return { changed: true, note: currentHostNote(host.note) };
    },
  };
}
