import { useEffect, useRef, useState } from 'react';
import type { HostProviderCandidate, HostProviderSettings, HostProviderState } from '@orchardworks/agent-remote-protocol';
import { errorWords, type MessageKey } from '@orchardworks/agent-client';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { Badge, Dialog, Field, TextInput } from '@orchardworks/agent-client-web/primitives';
import { ReauthenticationNotice } from '../../conversation/ReauthenticationNotice.js';
import type { HostPairingService } from '../../kernel/remote-host.js';
import { needsReauthentication } from '../../kernel/security-client.js';
import { providerReasonWords } from '../../kernel/provider-reasons.js';
import { Button } from '../../ui/Button.js';
import { ListRow } from '../../ui/ListRow.js';
import { SettingsNote } from '../../ui/SettingsRow.js';

type Translate = ReturnType<typeof useTranslate>;

/** Why a provider cannot run, in the reader's words; the Host's own text when its facts do not fill a sentence. */
export function providerReason(t: Translate, provider: Pick<HostProviderState, 'reason' | 'reasonCode' | 'reasonData'>): string | undefined {
  const words = providerReasonWords(provider.reasonCode, provider.reasonData);
  return words ? t(words.key, words.params) : provider.reason;
}

const sourceWords: Record<NonNullable<HostProviderState['executable']>['source'], MessageKey> = {
  setting: 'hosts.providers.exe.sourceSetting', environment: 'hosts.providers.exe.sourceEnvironment', automatic: 'hosts.providers.exe.sourceAutomatic',
};

/** Which program a coding agent runs, who chose it and, when the choice differs, what was configured: the content of the "Actual path" disclosure. */
export function ProviderExecutableLine({ provider }: { provider: HostProviderState }) {
  const t = useTranslate();
  const executable = provider.executable;
  if (!executable) return null;
  return <div className="lab-host-provider-executable">
    {executable.path
      ? <span>{executable.version ? t('hosts.providers.exe.usingVersion', { path: executable.path, version: executable.version }) : t('hosts.providers.exe.using', { path: executable.path })}</span>
      : executable.configuredPath ? <span>{t('hosts.providers.exe.configured', { path: executable.configuredPath })}</span> : null}
    <small>{t(sourceWords[executable.source])}{executable.path && executable.configuredPath && executable.configuredPath !== executable.path ? ` · ${t('hosts.providers.exe.configured', { path: executable.configuredPath })}` : ''}</small>
  </div>;
}

/** Lists what the Host can find for one coding agent, takes a typed path, and saves the choice; the Host checks it before saving. */
export function ProviderExecutablePicker({ hostId, provider, revision, service, onChosen, onStale, onClose }: {
  hostId: string; provider: HostProviderState; revision: string; service: HostPairingService;
  onChosen(next: HostProviderSettings): void; onStale(): void; onClose(): void;
}) {
  const t = useTranslate();
  const words = useRef(t); words.current = t;
  const [candidates, setCandidates] = useState<HostProviderCandidate[]>();
  const [listFailure, setListFailure] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [reauthenticate, setReauthenticate] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let current = true;
    service.providerCandidates!(hostId, provider.providerId).then(
      listing => { if (current && mounted.current) setCandidates(listing.candidates); },
      reason => { if (current && mounted.current) { setListFailure(errorWords(reason, words.current, 'hosts.providers.exe.listFailed')); setCandidates([]); } });
    return () => { current = false; };
  }, [hostId, provider.providerId, service]);
  async function choose(path: string | null) {
    if (busy) return;
    setBusy(true); setFailure(undefined); setReauthenticate(false);
    try {
      const next = await service.providerExecutable!(hostId, { providerId: provider.providerId, path, revision });
      if (mounted.current) onChosen(next);
    } catch (reason) {
      if (!mounted.current) return;
      if (needsReauthentication(reason)) setReauthenticate(true);
      else {
        setFailure(errorWords(reason, words.current, 'hosts.providers.exe.failed'));
        if (typeof reason === 'object' && reason && 'status' in reason && reason.status === 409) onStale();
      }
    } finally { if (mounted.current) setBusy(false); }
  }
  return <Dialog open title={t('hosts.providers.exe.chooseLabel', { name: provider.displayName })} onClose={onClose} footer={<Button onClick={onClose}>{t('hosts.providers.exe.close')}</Button>}>
    <div className="lab-host-provider-picker">
      <ListRow disabled={busy} title={t('hosts.providers.exe.automatic')} subtitle={t('hosts.providers.exe.automaticHint')} aria-label={t('hosts.providers.exe.useAutomatic', { name: provider.displayName })}
        selected={provider.executable?.source === 'automatic'} onClick={() => void choose(null)} />
      {candidates === undefined ? <SettingsNote role="status">{t('hosts.providers.exe.loading')}</SettingsNote> : null}
      {listFailure ? <SettingsNote tone="danger">{listFailure}</SettingsNote> : candidates?.length === 0 ? <SettingsNote>{t('hosts.providers.exe.none')}</SettingsNote> : null}
      {candidates?.map(candidate => <ListRow key={candidate.path} disabled={busy || candidate.reasonCode !== undefined} title={<span translate="no">{candidate.path}</span>}
        subtitle={[t(candidate.source === 'path' ? 'hosts.providers.exe.onPath' : 'hosts.providers.exe.known'), candidate.version ? t('hosts.providers.exe.version', { version: candidate.version }) : undefined,
          candidate.reasonCode ? providerReason(t, candidate) : undefined].filter(Boolean).join(' · ')}
        trailing={candidate.current ? <Badge tone="brand" label={t('hosts.providers.exe.inUse')} /> : undefined} aria-label={t('hosts.providers.exe.use', { path: candidate.path })}
        onClick={() => void choose(candidate.path)} />)}
      <Field label={t('hosts.providers.exe.typed')} hint={t('hosts.providers.exe.typedHint')}>
        <TextInput value={typed} spellCheck={false} autoComplete="off" disabled={busy} onChange={event => setTyped(event.target.value)} />
      </Field>
      <div className="lab-host-provider-actions"><Button disabled={busy || typed.trim() === ''} onClick={() => void choose(typed.trim())}>{t('hosts.providers.exe.useTyped')}</Button></div>
      {reauthenticate ? <ReauthenticationNotice /> : null}
      {failure ? <SettingsNote tone="danger">{failure}</SettingsNote> : null}
    </div>
  </Dialog>;
}
