import { useCallback, useEffect, useMemo, useState } from 'react';
import { RemoteChainClient } from '@orchardworks/agent-client';
import { ABOUT_FACTS, type AboutFact, type ChainAction } from '@orchardworks/agent-remote-protocol';
import { Button, EmptyState, Field, TextInput } from '@orchardworks/agent-client-web/primitives';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { workspaceFetch } from '../../kernel/workspace-access.js';
import { SettingsBody, SettingsForm, SettingsItem, SettingsList, SettingsLoading, SettingsNote, SettingsSection } from '../../ui/SettingsRow.js';

const REFRESH_MS = 15_000;
type LibraryClient = Pick<RemoteChainClient, 'list' | 'act'>;

/**
 * Settings > About you: the facts every bot of the account knows. A bot's additions carry its name; the person edits any fact in place
 * (saved when the field loses focus), removes it, or adds one. The time zone is the account's setting, shown here because every bot reads it.
 */
export function AboutSettings({ baseUrl, client: given }: { baseUrl: string; client?: LibraryClient }) {
  const t = useTranslate();
  const client = useMemo(() => given ?? new RemoteChainClient(baseUrl, workspaceFetch), [given, baseUrl]);
  const [about, setAbout] = useState<AboutFact[]>(), [zone, setZone] = useState<string>(), [failed, setFailed] = useState(false), [busy, setBusy] = useState(false), [draft, setDraft] = useState('');
  const load = useCallback(async () => { try { const view = await client.list(); if (view.library) { setAbout(view.library.about); setZone(view.library.timeZone); } } catch { setFailed(true); } }, [client]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);
  const save = async (next: ReadonlyArray<{ id?: string; text: string }>) => {
    if (busy) return;
    setBusy(true); setFailed(false);
    try { await client.act({ action: 'about_set', about: [...next] } satisfies ChainAction); setDraft(''); } catch { setFailed(true); } finally { setBusy(false); await load(); }
  };
  const title = t('library.about.title');
  if (!about) return failed ? <SettingsSection title={title}><SettingsNote tone="danger">{t('library.about.failed')}</SettingsNote></SettingsSection> : <SettingsLoading title={title} />;
  const keep = about.map(({ id, text }) => ({ id, text }));
  const full = about.length >= ABOUT_FACTS;
  const add = () => { const text = draft.trim(); if (text && !full) void save([...keep, { text }]); };
  return <SettingsSection title={title}>
    <SettingsNote>{t('library.about.hint')}</SettingsNote>
    <SettingsNote>{zone ? t('library.about.zone', { zone }) : t('library.about.zoneUnset')}</SettingsNote>
    {about.length ? <SettingsList label={title}>
      {about.map(fact => <SettingsItem key={`${fact.id}:${fact.text}`} title={<Field label={t('library.about.fact')} className="lab-field-quiet">
        <TextInput defaultValue={fact.text} maxLength={300} disabled={busy}
          onBlur={event => { const text = event.target.value.trim(); if (text && text !== fact.text) void save(keep.map(item => item.id === fact.id ? { id: fact.id, text } : item)); }} /></Field>}
        {...(fact.by ? { meta: fact.via === 'review' ? t('library.review.addedBy', { name: fact.by }) : t('library.about.by', { name: fact.by }) } : {})}
        actions={<Button size="small" variant="destructive" disabled={busy} onClick={() => void save(keep.filter(item => item.id !== fact.id))}>{t('library.about.remove')}</Button>} />)}
    </SettingsList> : <SettingsBody><EmptyState title={t('library.about.empty')} /></SettingsBody>}
    <SettingsForm label={t('library.about.add')} onSubmit={add}>
      <Field label={t('library.about.add')} {...(full ? { hint: t('library.about.full', { count: ABOUT_FACTS }) } : {})}>
        <TextInput value={draft} maxLength={300} disabled={busy || full} onChange={event => setDraft(event.target.value)} /></Field>
      <div><Button type="submit" variant="primary" disabled={busy || full || !draft.trim()}>{t('library.about.addButton')}</Button></div>
    </SettingsForm>
    {failed ? <SettingsNote tone="danger">{t('library.about.failed')}</SettingsNote> : null}
  </SettingsSection>;
}
