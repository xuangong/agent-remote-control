import { useCallback, useEffect, useMemo, useState } from 'react';
import { RemoteChainClient } from '@orchardworks/agent-client';
import { PROFILE_ENTRIES, type ChainAction, type LibraryView, type MemoryTier } from '@orchardworks/agent-remote-protocol';
import { Button, Disclosure, EmptyState, Field, TextInput } from '@orchardworks/agent-client-web/primitives';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { workspaceFetch } from '../../kernel/workspace-access.js';
import { SettingsBody, SettingsForm, SettingsItem, SettingsList, SettingsLoading, SettingsNote, SettingsSection } from '../../ui/SettingsRow.js';

const REFRESH_MS = 15_000;
type LibraryClient = Pick<RemoteChainClient, 'list' | 'act'>;

/**
 * Settings > About you: shared facts and private self-review proposals. A bot's additions carry its name; the person edits any fact in place
 * (saved when the field loses focus), removes it, or adds one. The time zone is the account's setting, shown here because every bot reads it.
 */
export function AboutSettings({ baseUrl, client: given }: { baseUrl: string; client?: LibraryClient }) {
  const t = useTranslate();
  const client = useMemo(() => given ?? new RemoteChainClient(baseUrl, workspaceFetch), [given, baseUrl]);
  const [library, setLibrary] = useState<LibraryView>(), [failed, setFailed] = useState(false), [busy, setBusy] = useState(false), [draft, setDraft] = useState('');
  const load = useCallback(async () => { try { const view = await client.list(); if (view.library) setLibrary(view.library); } catch { setFailed(true); } }, [client]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);
  const run = async (action: ChainAction, after?: () => void) => {
    if (busy) return;
    setBusy(true); setFailed(false);
    try { await client.act(action); after?.(); } catch { setFailed(true); } finally { setBusy(false); await load(); }
  };
  const { about, aboutShelf: shelf, timeZone: zone, aboutVersion: version = 0, aboutProposals: proposals = [] } = library ?? {};
  const save = (next: ReadonlyArray<{ id?: string; text: string }>) => run({ action: 'about_set', version, about: [...next] }, () => setDraft(''));
  const title = t('library.about.title');
  if (!about) return failed ? <SettingsSection title={title}><SettingsNote tone="danger">{t('library.about.failed')}</SettingsNote></SettingsSection> : <SettingsLoading title={title} />;
  const keep = about.map(({ id, text }) => ({ id, text }));
  const full = about.length >= PROFILE_ENTRIES;
  const entries = [...(shelf?.notes ?? []), ...[...(shelf?.log ?? [])].reverse()];
  const attribution = (fact: { by?: string; via?: 'review' }) => fact.via === 'review'
    ? [fact.by, t('library.about.legacy')].filter(Boolean).join(' · ')
    : fact.by ? t('library.about.by', { name: fact.by }) : undefined;
  const tier = (name: MemoryTier, days?: number) => name === 'profile' ? t('library.about.profile')
    : name === 'log' ? t('library.about.history') : days ? t('library.about.days', { count: days }) : t('library.about.temporary');
  const day = (at: number) => new Date(at).toLocaleDateString();
  const add = () => { const text = draft.trim(); if (text && !full) void save([...keep, { text }]); };
  return <SettingsSection title={title}>
    <SettingsNote>{t('library.about.hint')}</SettingsNote>
    <SettingsNote>{zone ? t('library.about.zone', { zone }) : t('library.about.zoneUnset')}</SettingsNote>
    {proposals.length > 0 && <SettingsList label={t('library.about.pending')}>
      {proposals.map(item => {
        const decide = (decision: 'approve' | 'dismiss') => void run({ action: 'about_decide', proposal: item.id, decision, version });
        const author = item.op === 'add' && item.via ? t('library.review.addedBy', { name: item.by }) : t('library.about.suggested', { name: item.by });
        const original = item.op === 'add' ? undefined : `${tier(item.target.tier)} · ${item.target.text}`;
        const proposed = item.op === 'remove' ? undefined : `${tier(item.tier, item.days)} · ${item.text}`;
        return <SettingsItem key={item.id} title={item.op === 'replace' ? <>{original}<br />→ {proposed}</> : original ?? proposed}
          meta={author} actions={<>
            <Button size="small" disabled={busy} onClick={() => decide('approve')}>{item.op === 'remove' ? t('library.about.confirmRemoval')
              : item.op === 'replace' ? t('library.about.confirmReplacement') : t('library.about.share')}</Button>
            <Button size="small" disabled={busy} onClick={() => decide('dismiss')}>{t('library.about.dismiss')}</Button>
          </>} />;
      })}
    </SettingsList>}
    {about.length ? <SettingsList label={title}>
      {about.map(fact => <SettingsItem key={`${fact.id}:${fact.text}`} title={<Field label={t('library.about.fact')} className="lab-field-quiet">
        <TextInput defaultValue={fact.text} readOnly={fact.via === 'review'} maxLength={300} disabled={busy}
          onBlur={event => { const text = event.target.value.trim(); if (text && text !== fact.text) void save(keep.map(item => item.id === fact.id ? { id: fact.id, text } : item)); }} /></Field>}
        meta={attribution(fact)}
        actions={<>
          {fact.via === 'review' && <Button size="small" disabled={busy}
            onClick={() => void save(keep.map(item => item.id === fact.id ? { text: item.text } : item))}>{t('library.about.share')}</Button>}
          <Button size="small" variant="destructive" disabled={busy} onClick={() => void save(keep.filter(item => item.id !== fact.id))}>{t('library.about.remove')}</Button>
        </>} />)}
    </SettingsList> : <SettingsBody><EmptyState title={t('library.about.empty')} /></SettingsBody>}
    <SettingsForm label={t('library.about.add')} onSubmit={add}>
      <Field label={t('library.about.add')} {...(full ? { hint: t('library.about.full', { count: PROFILE_ENTRIES }) } : {})}>
        <TextInput value={draft} maxLength={300} disabled={busy || full} onChange={event => setDraft(event.target.value)} /></Field>
      <div><Button type="submit" variant="primary" disabled={busy || full || !draft.trim()}>{t('library.about.addButton')}</Button></div>
    </SettingsForm>
    {entries.length ? <SettingsBody><Disclosure summary={t('library.about.shelf', { count: entries.length })}>
      <SettingsNote>{t('library.about.shelfHint')}</SettingsNote>
      <SettingsList label={t('library.about.shelf', { count: entries.length })}>
        {entries.map(entry => <SettingsItem key={entry.id} title={entry.text}
          meta={[entry.expiresAt !== undefined ? t('library.about.note', { date: day(entry.expiresAt) }) : t('library.about.log', { date: day(entry.at) }), attribution(entry)].filter(Boolean).join(' · ')}
          actions={<Button size="small" variant="destructive" disabled={busy} onClick={() => void run({ action: 'about_forget', version, fact: entry.id })}>{t('library.about.remove')}</Button>} />)}
      </SettingsList>
    </Disclosure></SettingsBody> : null}
    {failed ? <SettingsNote tone="danger">{t('library.about.failed')}</SettingsNote> : null}
  </SettingsSection>;
}
