import { useEffect, useState } from 'react';
import { HOST_NOTE_HISTORY, HOST_NOTE_LIMIT, type HostNoteAuthor, type HostNoteEdit } from '@orchardworks/agent-remote-protocol';
import type { MessageKey } from '@orchardworks/agent-client';
import { Button, TextArea } from '@orchardworks/agent-client-web/primitives';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { DirectoryError } from '../../kernel/directory-client.js';
import type { HostNoteDetail, HostPairingService, RemoteHost } from '../../kernel/remote-host.js';
import { SettingsBody, SettingsNote, SettingsSection } from '../../ui/SettingsRow.js';

export type HostNoteService = Pick<HostPairingService, 'hostNote' | 'setHostNote' | 'restoreHostNote'>;

const length = (text: string) => [...text].length;
const when = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const excerpt = (text: string) => { const flat = text.replace(/\s+/g, ' ').trim(); return flat.length > 160 ? `${flat.slice(0, 159)}…` : flat; };
const latestVersion = (detail: HostNoteDetail) => detail.history?.[0]?.version ?? detail.note?.version ?? 0;

/**
 * A computer's environment note on its Overview, a card below its name. The owner edits it in place with a character count and keeps a short
 * history to read and restore; a recipient of a lent computer only reads the current note. The note is the owner's data kept by the Relay, and a
 * bot may write it too, so the card shows who last edited it and why. A save or a restore asks the page to read the Hosts again.
 */
export function HostNote({ host, service, onSaved }: { host: RemoteHost; service: HostNoteService; onSaved(): void }) {
  const t = useTranslate();
  const [detail, setDetail] = useState<HostNoteDetail>();
  const [draft, setDraft] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ key: MessageKey; values?: Record<string, string | number> }>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyProblem, setHistoryProblem] = useState(false);
  const hostVersion = host.note?.version ?? 0;
  // A bot or another page wrote a newer note than the one this card fetched: forget the fetch and read again when the history is open.
  const stale = detail !== undefined && hostVersion > latestVersion(detail);
  useEffect(() => { if (stale) setDetail(undefined); }, [stale]);
  const fresh = stale ? undefined : detail;
  const note = fresh ? fresh.note : host.note ?? null;
  const owned = fresh ? fresh.canEdit : host.access !== 'shared';
  const canEdit = owned && service.setHostNote !== undefined;
  const history = fresh?.history;
  useEffect(() => {
    if (!historyOpen || fresh || !service.hostNote) return;
    let current = true;
    setHistoryProblem(false);
    service.hostNote(host.id).then(value => { if (current) setDetail(value); }, () => { if (current) setHistoryProblem(true); });
    return () => { current = false; };
  }, [historyOpen, fresh, service, host.id]);

  const editing = draft !== undefined;
  const count = editing ? length(draft) : 0, over = count > HOST_NOTE_LIMIT;
  const closeEditor = () => { setDraft(undefined); setProblem(undefined); };
  function failed(error: unknown, fallback: MessageKey) {
    if (error instanceof DirectoryError && error.status === 403) setProblem({ key: 'hosts.note.forbidden' });
    else if (error instanceof DirectoryError && error.status === 400) setProblem({ key: 'hosts.note.refused', values: { reason: error.message } });
    else setProblem({ key: fallback });
  }
  async function save() {
    if (draft === undefined || over || !service.setHostNote) return;
    setBusy(true); setProblem(undefined);
    try { setDetail(await service.setHostNote(host.id, draft)); setDraft(undefined); onSaved(); }
    catch (error) { failed(error, 'hosts.note.failed'); }
    finally { setBusy(false); }
  }
  async function restore(version: number) {
    if (!service.restoreHostNote) return;
    setBusy(true); setProblem(undefined);
    try { setDetail(await service.restoreHostNote(host.id, version)); onSaved(); }
    catch (error) { failed(error, 'hosts.note.failed'); }
    finally { setBusy(false); }
  }
  const who = (by: HostNoteAuthor) => by.kind === 'bot' ? t('hosts.note.byBot', { name: by.name }) : t('hosts.note.byPerson');
  const words = (item: HostNoteEdit) => item.text === '' ? t('hosts.note.cleared') : excerpt(item.text);

  return <SettingsSection title={t('hosts.note.title')}>
    <SettingsNote>{t('hosts.note.hint')}</SettingsNote>
    <SettingsBody>
      {editing
        ? <form className="lab-host-note-edit" onSubmit={event => { event.preventDefault(); void save(); }}>
          <TextArea autoFocus value={draft} disabled={busy} rows={4} maxRows={14} aria-label={t('hosts.note.field')} placeholder={t('hosts.note.placeholder')} spellCheck={false}
            onChange={event => setDraft(event.target.value)}
            onKeyDown={event => { if (event.key === 'Escape') closeEditor(); else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) { event.preventDefault(); void save(); } }} />
          <div className="lab-host-note-actions">
            <small className="lab-host-note-count" data-over={over ? '' : undefined} aria-live="off">{t('hosts.note.count', { count, max: HOST_NOTE_LIMIT })}</small>
            <Button size="small" disabled={busy} onClick={closeEditor}>{t('common.cancel')}</Button>
            <Button type="submit" variant="primary" size="small" disabled={busy || over}>{t('common.save')}</Button>
          </div>
        </form>
        : <div className="lab-host-note-read">
          {note ? <p className="lab-host-note-text">{note.text}</p> : <p className="lab-host-note-empty">{t(owned ? 'hosts.note.empty' : 'hosts.note.emptyRecipient')}</p>}
          {note ? <small className="lab-host-note-meta">{t('hosts.note.editedBy', { who: who(note.by), time: when(note.at) })}{note.why ? ` · ${t('hosts.note.why', { why: note.why })}` : ''}</small> : null}
          <div className="lab-host-note-actions">
            {canEdit ? <Button size="small" onClick={() => setDraft(note?.text ?? '')}>{t(note ? 'common.edit' : 'hosts.note.add')}</Button> : null}
            {owned && service.hostNote ? <Button size="small" aria-expanded={historyOpen} onClick={() => setHistoryOpen(open => !open)}>{t(historyOpen ? 'hosts.note.historyHide' : 'hosts.note.history')}</Button> : null}
          </div>
        </div>}
    </SettingsBody>
    {problem ? <SettingsNote role="alert">{t(problem.key, { max: HOST_NOTE_LIMIT, count, ...problem.values })}</SettingsNote> : null}
    {editing && over ? <SettingsNote role="alert">{t('hosts.note.over', { count, max: HOST_NOTE_LIMIT })}</SettingsNote> : null}
    {historyOpen && owned ? <SettingsBody label={t('hosts.note.history')}>
      {historyProblem ? <p className="lab-host-note-empty" role="alert">{t('hosts.note.historyFailed')}</p>
        : !history ? <p className="lab-host-note-empty" role="status">{t('hosts.note.historyLoading')}</p>
        : <>
          <small className="lab-host-note-meta">{t('hosts.note.historyHint', { max: HOST_NOTE_HISTORY })}</small>
          <ol className="lab-host-note-history">
            {history.map((item, index) => <li key={item.version} className="lab-host-note-version" data-current={index === 0 ? '' : undefined}>
              <div className="lab-host-note-version-head">
                <strong>{t('hosts.note.version', { version: item.version })}</strong>
                {index === 0 ? <span className="lab-host-note-badge">{t('hosts.note.current')}</span> : null}
                <small>{who(item.by)} · {when(item.at)}</small>
              </div>
              <p className="lab-host-note-version-text">{words(item)}</p>
              {item.restoredFrom !== undefined ? <small className="lab-host-note-meta">{t('hosts.note.restoredFrom', { version: item.restoredFrom })}</small> : null}
              {item.why ? <small className="lab-host-note-meta">{t('hosts.note.why', { why: item.why })}</small> : null}
              {index > 0 && canEdit ? <Button size="small" disabled={busy} aria-label={t('hosts.note.restoreLabel', { version: item.version })} onClick={() => void restore(item.version)}>{t('hosts.note.restore')}</Button> : null}
            </li>)}
          </ol>
        </>}
    </SettingsBody> : null}
  </SettingsSection>;
}
