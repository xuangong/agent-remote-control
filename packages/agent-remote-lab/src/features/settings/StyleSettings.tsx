import { useEffect, useMemo, useState } from 'react';
import { RemoteChainClient } from '@orchardworks/agent-client';
import { STYLE_LIMIT, type LaunchPolicy, type ChainAction } from '@orchardworks/agent-remote-protocol';
import { Field, SaveBar, TextArea } from '@orchardworks/agent-client-web/primitives';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { workspaceFetch } from '../../kernel/workspace-access.js';
import { SettingsBody, SettingsLoading, SettingsNote, SettingsSection, SwitchRow } from '../../ui/SettingsRow.js';

type StyleClient = Pick<RemoteChainClient, 'list' | 'act'>;

/**
 * Settings > Style: how every assistant speaks and conducts itself (tone, language, length). Only the person writes it; saving an empty
 * text clears it. What an assistant is for stays in its mission.
 */
export function StyleSettings({ baseUrl, client: given }: { baseUrl: string; client?: StyleClient }) {
  const t = useTranslate();
  const client = useMemo(() => given ?? new RemoteChainClient(baseUrl, workspaceFetch), [given, baseUrl]);
  const [policy, setPolicy] = useState<LaunchPolicy | 'inherit'>('inherit');
  const [updating, setUpdating] = useState(false), [policyFailed, setPolicyFailed] = useState(false);
  const [saved, setSaved] = useState<string>(), [draft, setDraft] = useState(''), [failed, setFailed] = useState(false), [busy, setBusy] = useState(false), [done, setDone] = useState(false);
  useEffect(() => {
    let live = true;
    client.list().then(view => { if (live && view.library) { const text = view.library.style ?? ''; setSaved(text); setDraft(text); setPolicy(view.library.launchPolicy ?? 'inherit'); } }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [client]);
  const title = t('library.style.title');
  if (saved === undefined) return failed ? <SettingsSection title={title}><SettingsNote tone="danger">{t('library.style.failed')}</SettingsNote></SettingsSection> : <SettingsLoading title={title} />;
  const text = draft.trim(), dirty = text !== saved, over = draft.length > STYLE_LIMIT;
  const save = async () => {
    if (busy || over) return;
    setBusy(true); setFailed(false);
    try { await client.act({ action: 'style_set', ...(text ? { style: text } : {}) } satisfies ChainAction); setSaved(text); setDraft(text); setDone(true); } catch { setFailed(true); } finally { setBusy(false); }
  };
  const changePolicy = async (next: LaunchPolicy | 'inherit') => {
    if (updating) return;
    setUpdating(true); setPolicyFailed(false);
    try { await client.act({ action: 'launch_policy_set', policy: next }); setPolicy(next); }
    catch { setPolicyFailed(true); } finally { setUpdating(false); }
  };
  return <><SettingsSection title={title}>
    <SettingsNote>{t('library.style.hint')}</SettingsNote>
    <SettingsBody>
      <Field className="lab-details-field-bare" label={t('library.style.title')} hint={<span className="lab-details-count" data-over={over || undefined}>{t('library.style.count', { count: draft.length, max: STYLE_LIMIT })}</span>}>
        <TextArea value={draft} placeholder={t('library.style.placeholder')} maxLength={STYLE_LIMIT} rows={3} maxRows={8} disabled={busy} onChange={event => { setDraft(event.target.value); setDone(false); }} />
      </Field>
      <SaveBar dirty={dirty && !over} saving={busy} saved={done && !dirty} saveLabel={t('library.style.save')} savedLabel={t('common.saved')} discardLabel={t('common.discard')}
        onSave={() => void save()} onDiscard={() => { setDraft(saved); setDone(false); }} />
    </SettingsBody>
    {failed ? <SettingsNote tone="danger">{t('library.style.failed')}</SettingsNote> : null}
  </SettingsSection>
  <SettingsSection title={t('library.launch.title')}>
    <SwitchRow label={t('library.launch.codex')} hint={t('library.launch.hint')} checked={policy !== 'inherit'} disabled={updating}
      onChange={enabled => void changePolicy(enabled ? 'codex' : 'inherit')} />
    {policy !== 'inherit' ? <SwitchRow label={t('library.launch.exception')} hint={t('library.launch.permission')} checked={policy === 'codex-with-claude'} disabled={updating}
      onChange={enabled => void changePolicy(enabled ? 'codex-with-claude' : 'codex')} /> : null}
    {policyFailed ? <SettingsNote tone="danger">{t('library.launch.failed')}</SettingsNote> : null}
  </SettingsSection></>;
}
