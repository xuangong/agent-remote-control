import { useCallback, useEffect, useMemo, useState } from 'react';
import { RemoteChainClient } from '@orchardworks/agent-client';
import { ABOUT_FACTS, type AboutFact, type ChainAction } from '@orchardworks/agent-remote-protocol';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { workspaceFetch } from '../../kernel/workspace-access.js';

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
  if (!about) return failed ? <p role="alert">{t('library.about.failed')}</p> : null;
  const keep = about.map(({ id, text }) => ({ id, text }));
  const full = about.length >= ABOUT_FACTS;
  return <div className="lab-library">
    <p className="lab-setting-note">{zone ? t('library.about.zone', { zone }) : t('library.about.zoneUnset')}</p>
    {about.length ? <ul className="lab-library-list" aria-label={t('library.about.title')}>
      {about.map(fact => <li key={`${fact.id}:${fact.text}`}>
        <input aria-label={t('library.about.fact')} defaultValue={fact.text} maxLength={300} disabled={busy}
          onBlur={event => { const text = event.target.value.trim(); if (text && text !== fact.text) void save(keep.map(item => item.id === fact.id ? { id: fact.id, text } : item)); }} />
        {fact.by ? <small>{t('library.about.by', { name: fact.by })}</small> : null}
        <button type="button" className="lab-assistant-action" disabled={busy} onClick={() => void save(keep.filter(item => item.id !== fact.id))}>{t('library.about.remove')}</button>
      </li>)}
    </ul> : <p className="lab-assistant-empty">{t('library.about.empty')}</p>}
    <form className="lab-bot-audit-thresholds" onSubmit={event => { event.preventDefault(); const text = draft.trim(); if (text && !full) void save([...keep, { text }]); }}>
      <label>{t('library.about.add')}<input value={draft} maxLength={300} disabled={busy || full} onChange={event => setDraft(event.target.value)} /></label>
      <button type="submit" className="lab-assistant-action" disabled={busy || full || !draft.trim()}>{t('library.about.addButton')}</button>
      {full ? <p className="lab-setting-note">{t('library.about.full', { count: ABOUT_FACTS })}</p> : null}
    </form>
    {failed ? <p role="alert">{t('library.about.failed')}</p> : null}
  </div>;
}
