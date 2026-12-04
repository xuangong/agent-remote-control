import { useState } from 'react';
import { HOST_NAME_LIMIT, normalizeHostName } from '@orchardworks/agent-remote-protocol';
import type { MessageKey } from '@orchardworks/agent-client';
import { Button, TextInput } from '@orchardworks/agent-client-web/primitives';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { DirectoryError } from '../../kernel/directory-client.js';
import type { RemoteHost } from '../../kernel/remote-host.js';
import { SettingsActions, SettingsNote, SettingsRow, SettingsSection } from '../../ui/SettingsRow.js';

export interface HostNameService { setHostName(hostId: string, name: string | null): Promise<{ name: string; machineName?: string; nameSet: boolean }> }

/**
 * A computer's name on its Overview. The owner edits it in place (Enter saves, Escape leaves it) or goes back to the name the computer reports;
 * a recipient only reads it. The name is the owner's display data kept by the Relay, so a save asks the page to read the Hosts again.
 */
export function HostName({ host, setName, onSaved }: { host: RemoteHost; setName: HostNameService['setHostName']; onSaved(): void }) {
  const t = useTranslate();
  const owned = host.access !== 'shared';
  const [draft, setDraft] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<MessageKey>();
  const editing = draft !== undefined;
  async function save(name: string | null) {
    const clean = name === null ? null : normalizeHostName(name);
    if (clean === undefined) { setProblem('hosts.name.invalid'); return; }
    setBusy(true); setProblem(undefined);
    try { await setName(host.id, clean); setDraft(undefined); onSaved(); }
    catch (error) { setProblem(error instanceof DirectoryError && error.status === 403 ? 'hosts.name.forbidden' : 'hosts.name.failed'); }
    finally { setBusy(false); }
  }
  return <SettingsSection>
    <SettingsRow label={t('hosts.name.label')} {...(owned ? { hint: t('hosts.name.hint') } : {})}>
      {editing
        ? <form className="lab-host-name-edit" onSubmit={event => { event.preventDefault(); void save(draft); }}>
          <TextInput autoFocus value={draft} disabled={busy} aria-label={t('hosts.name.field')} autoComplete="off" spellCheck={false}
            onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); void save(draft); } else if (event.key === 'Escape') { setDraft(undefined); setProblem(undefined); } }} />
          <Button type="submit" variant="primary" size="small" disabled={busy}>{t('common.save')}</Button>
          <Button size="small" disabled={busy} onClick={() => { setDraft(undefined); setProblem(undefined); }}>{t('common.cancel')}</Button>
        </form>
        : <div className="lab-host-name-read"><strong>{host.name}</strong>
          {owned ? <Button size="small" onClick={() => setDraft(host.name)}>{t('common.rename')}</Button> : null}</div>}
    </SettingsRow>
    {host.nameSet && host.machineName ? <SettingsNote>{t('hosts.name.reported', { name: host.machineName })}</SettingsNote> : null}
    {owned && host.nameSet && !editing ? <SettingsActions><Button size="small" disabled={busy} onClick={() => void save(null)}>{t('hosts.name.reset')}</Button></SettingsActions> : null}
    {problem ? <SettingsNote role="alert">{t(problem, { max: HOST_NAME_LIMIT })}</SettingsNote> : null}
  </SettingsSection>;
}
