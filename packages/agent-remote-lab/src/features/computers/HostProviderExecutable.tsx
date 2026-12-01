import { useEffect, useRef, useState } from 'react';
import type { HostProviderCandidate, HostProviderSettings, HostProviderState } from '@orchardworks/agent-remote-protocol';
import { errorWords, type MessageKey } from '@orchardworks/agent-client';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { Field, TextInput } from '@orchardworks/agent-client-web/primitives';
import { ReauthenticationNotice } from '../../conversation/ReauthenticationNotice.js';
import type { HostPairingService } from '../../kernel/remote-host.js';
import { needsReauthentication } from '../../kernel/security-client.js';
import { providerReasonWords } from '../../kernel/provider-reasons.js';
import { Button } from '../../ui/Button.js';

type Translate = ReturnType<typeof useTranslate>;

/** Why a provider cannot run, in the reader's words; the Host's own text when its facts do not fill a sentence. */
export function providerReason(t: Translate, provider: Pick<HostProviderState, 'reason' | 'reasonCode' | 'reasonData'>): string | undefined {
  const words = providerReasonWords(provider.reasonCode, provider.reasonData);
  return words ? t(words.key, words.params) : provider.reason;
}

const sourceWords: Record<NonNullable<HostProviderState['executable']>['source'], MessageKey> = {
  setting: 'hosts.providers.exe.sourceSetting', environment: 'hosts.providers.exe.sourceEnvironment', automatic: 'hosts.providers.exe.sourceAutomatic',
};

/** Which program a coding agent runs and who chose it. */
export function ProviderExecutableLine({ provider }: { provider: HostProviderState }) {
  const t = useTranslate();
  const executable = provider.executable;
  if (!executable) return null;
  return <div className="lab-host-provider-executable">
    {executable.path
      ? <span>{executable.version ? t('hosts.providers.exe.usingVersion', { path: executable.path, version: executable.version }) : t('hosts.providers.exe.using', { path: executable.path })}</span>
      : executable.configuredPath ? <span>{t('hosts.providers.exe.configured', { path: executable.configuredPath })}</span> : null}
    <small>{t(sourceWords[executable.source])}{executable.path && executable.configuredPath && executable.configuredPath !== executable.path ? ` · ${t('hosts.providers.exe.configured', { path: executable.configuredPath })}` : ''}</small>
    {executable.restartRequired ? <small role="status">{t('hosts.providers.exe.restart')}</small> : null}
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
  return <div className="lab-host-provider-picker">
    <div className="lab-host-provider-candidate">
      <span><strong>{t('hosts.providers.exe.automatic')}</strong><small>{t('hosts.providers.exe.automaticHint')}</small></span>
      <Button disabled={busy} aria-label={t('hosts.providers.exe.useAutomatic', { name: provider.displayName })} onClick={() => void choose(null)}>{t('hosts.providers.exe.useShort')}</Button>
    </div>
    {candidates === undefined ? <p role="status">{t('hosts.providers.exe.loading')}</p> : null}
    {listFailure ? <p role="alert">{listFailure}</p> : candidates?.length === 0 ? <p className="lab-control-note">{t('hosts.providers.exe.none')}</p> : null}
    {candidates?.map(candidate => <div key={candidate.path} className="lab-host-provider-candidate">
      <span>
        <strong>{candidate.path}</strong>
        <small>{[t(candidate.source === 'path' ? 'hosts.providers.exe.onPath' : 'hosts.providers.exe.known'),
          candidate.current ? t('hosts.providers.exe.inUse') : undefined,
          candidate.version ? t('hosts.providers.exe.version', { version: candidate.version }) : undefined].filter(Boolean).join(' · ')}</small>
        {candidate.reasonCode ? <small>{providerReason(t, candidate)}</small> : null}
      </span>
      <Button disabled={busy || candidate.reasonCode !== undefined} aria-label={t('hosts.providers.exe.use', { path: candidate.path })} onClick={() => void choose(candidate.path)}>{t('hosts.providers.exe.useShort')}</Button>
    </div>)}
    <Field label={t('hosts.providers.exe.typed')} hint={t('hosts.providers.exe.typedHint')}>
      <TextInput value={typed} spellCheck={false} autoComplete="off" disabled={busy} onChange={event => setTyped(event.target.value)} />
    </Field>
    <div className="lab-host-provider-actions">
      <Button disabled={busy || typed.trim() === ''} onClick={() => void choose(typed.trim())}>{t('hosts.providers.exe.useTyped')}</Button>
      <Button onClick={onClose}>{t('hosts.providers.exe.close')}</Button>
    </div>
    {reauthenticate ? <ReauthenticationNotice /> : null}
    {failure ? <p role="alert">{failure}</p> : null}
  </div>;
}
