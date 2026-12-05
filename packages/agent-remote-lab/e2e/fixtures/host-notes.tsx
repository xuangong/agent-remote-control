// A computer's environment note on its page, on builder states with no Relay: the owner's computer with a note and a history (a bot wrote the last edit), the
// same computer with no note (?note=none), and one lent to the viewer (?host=lent). ?fail=refused|forbidden|offline makes saving fail; the page's own words
// follow the browser language. `window.botWrites(text)` makes a bot save a newer note, as the Relay would show it on the next read of the Hosts.
import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { HttpPreviewClient } from '@orchardworks/agent-client';
import { bindAppearance, bindLanguage } from '@orchardworks/agent-client-web/browser';
import { MotionProvider } from '@orchardworks/agent-client-web/primitives';
import { LocaleProvider } from '@orchardworks/agent-client-web/react';
import { HOST_NOTE_LIMIT, editHostNote, currentHostNote, restoreHostNote, type HostNoteAuthor, type HostNoteRecord } from '@orchardworks/agent-remote-protocol';
import type { HostNoteDetail, RemoteHost } from '../../src/kernel/remote-host.js';
import { DirectoryError } from '../../src/kernel/directory-client.js';
import { ToastProvider } from '../../src/kernel/Toast.js';
import { ComputerSettings, type ComputerServices } from '../../src/features/settings/ComputerSettings.js';
import '../../src/ui/tokens.css';
import '../../src/app.css';
import '../../src/session-view-styles';
import '../../src/features/settings/settings.css';
import './orchard-primitives.css';

const params = new URLSearchParams(location.search);
const appearance = bindAppearance(document, localStorage);
const theme = params.get('theme');
if (theme === 'light' || theme === 'dark' || theme === 'system') appearance.set(theme);
const controller = { version: '0.3.30', revision: 'a'.repeat(40), platform: 'darwin', arch: 'arm64', nodeMajor: 22, remoteUpdate: true };
const person: HostNoteAuthor = { kind: 'person' };
const chief: HostNoteAuthor = { kind: 'bot', id: 'b_' + '1'.repeat(32), name: 'Chief' };
const day = (hour: number) => Date.UTC(2026, 11, 4, hour, 30);

let record: HostNoteRecord | undefined;
const apply = (result: ReturnType<typeof editHostNote>) => { if (!result.ok) throw new DirectoryError(result.message, 'invalid_request', 400); record = result.record; };
if (params.get('note') !== 'none') {
  apply(editHostNote(record, { text: 'Front-end repos under ~/work, use Claude.', by: person, at: day(8) }));
  apply(editHostNote(record, { text: 'Front-end repos under ~/work, use Claude.\nNode on this host is v18, too old for the new build.', by: chief, at: day(9), why: 'the build failed on node 18' }));
  apply(editHostNote(record, { text: 'Front-end repos under ~/work, use Claude. Small memory: at most 2 sessions.\n.NET and Windows tasks use Codex in D:\\repos.', by: person, at: day(10) }));
}
const lent = params.get('host') === 'lent';
const base: RemoteHost = { id: '0000-cccc-e5f6', name: 'Main Mac', online: true, access: lent ? 'shared' : 'owner', hostStatus: true, sessionControl: true, controller, managed: true,
  providers: [{ providerId: 'claude', displayName: 'Claude Code' }] };
const withNote = (): RemoteHost => { const note = currentHostNote(record); return note ? { ...base, note } : base; };
const status = { sampledAt: Date.UTC(2026, 11, 4), sessions: { running: 1, waiting: 0, idle: 0, failed: 0 }, cpu: { cores: 8, usage: 0.1 }, memory: { total: 100, used: 30 } };
const detail = (): HostNoteDetail => ({ note: currentHostNote(record) ?? null, canEdit: !lent, limit: HOST_NOTE_LIMIT, ...(lent ? {} : { history: [...(record?.edits ?? [])].reverse() }) });
const fails = () => {
  const mode = params.get('fail');
  if (mode === 'refused') throw new DirectoryError('Not saved: it contains something shaped like a credential (a key, token or password).', 'invalid_request', 400);
  if (mode === 'forbidden') throw new DirectoryError('Only the owner can manage this Host.', 'owner_required', 403);
  if (mode === 'offline') throw new Error('The Relay is unavailable.');
};

function Fixture() {
  const [hosts, setHosts] = useState([withNote()]);
  const sync = () => setHosts([withNote()]);
  useEffect(() => { (window as unknown as { botWrites(text: string): void }).botWrites = text => { apply(editHostNote(record, { text, by: chief, at: day(11), why: 'learned on a run' })); sync(); }; }, []);
  const services: ComputerServices = { hosts, loaded: true, previewClient: new HttpPreviewClient('http://fixture/'),
    tunnelService: { status: async () => { throw new Error('unused'); }, start: async () => { throw new Error('unused'); }, stop: async () => { throw new Error('unused'); } } as ComputerServices['tunnelService'],
    service: { hosts: async () => ({ hosts }), hostStatus: async () => status, pair: async () => { throw new Error('unused'); },
      async hostNote() { return detail(); },
      async setHostNote(_id, text, why) { fails(); apply(editHostNote(record, { text, by: person, at: day(12), ...(why ? { why } : {}) })); sync(); return detail(); },
      async restoreHostNote(_id, version) { fails(); const result = restoreHostNote(record, { version, by: person, at: day(12) }); if (!result.ok) throw new DirectoryError(result.message, 'note_version_not_found', 404); record = result.record; sync(); return detail(); } },
    openPreviewSource: () => undefined, onRevoked: () => undefined };
  return <div style={{ maxWidth: 760, margin: '0 auto' }}><ComputerSettings services={services} visible /></div>;
}
createRoot(document.getElementById('root')!).render(<LocaleProvider language={bindLanguage(document, localStorage, window)}><MotionProvider><ToastProvider><Fixture /></ToastProvider></MotionProvider></LocaleProvider>);
