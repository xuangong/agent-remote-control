import { hostDisplayLabel, hostEnvironmentLabels, matchesHostEnvironment } from './host-environment.js';
import type { HostStatus } from '@orchardworks/agent-remote-protocol';
import { useHostLoads } from './use-host-loads.js';
import { hostLabels } from '../../kernel/host-display.js';
import { useFeedbackToast } from '../../kernel/Toast.js';
import { useState } from 'react';
import { Button } from '../../ui/Button.js';
import { errorWords } from '@orchardworks/agent-client';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { Select, TextInput } from '@orchardworks/agent-client-web/primitives';

import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';

/** One line of what a Host reports about where it runs, and the way to the computer's page, where everything about it lives. */
function HostStatusLine({ host, onOpenComputer }: { host: RemoteHost; onOpenComputer?(hostId: string): void }) {
  const t = useTranslate();
  const labels = hostEnvironmentLabels(host, t);
  return <div className="lab-host-environment" aria-label={t('hosts.env.label')}>
    <small>{labels.length ? labels.join(' · ') : t('hosts.env.unknown')}</small>
    {onOpenComputer ? <Button size="small" variant="plain" onClick={() => onOpenComputer(host.id)}>{t('hosts.picker.openComputer')}</Button> : null}
  </div>;
}

/** Revoke Host with its confirmation, for a Host the reader owns and a service that can revoke. */
/** `uninstalled`: the computer's Controller is gone, so the action is worded as removing the computer, not revoking a live connection. */
export function HostRevoke({ host, service, onRevoked, uninstalled = false }: { host: RemoteHost; service: HostPairingService; onRevoked(): void; uninstalled?: boolean }) {
  const t = useTranslate();
  const [confirming, setConfirming] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [failure, setFailure] = useState<string>();
  useFeedbackToast(t('hosts.toast.connection'), failure);
  async function revoke(): Promise<void> {
    if (!service.revoke || revoking) return;
    setRevoking(true);
    setFailure(undefined);
    try { await service.revoke(host.id); setConfirming(false); onRevoked(); }
    catch (error) { setFailure(errorWords(error, t, 'hosts.revoke.failed')); }
    finally { setRevoking(false); }
  }
  if (!host.managed || host.access === 'shared' || !service.revoke) return null;
  return <>
    <Button variant="destructive" onClick={() => setConfirming(true)}>{uninstalled ? t('hosts.remove.action') : t('hosts.revoke.action')}</Button>
    {confirming ? <div role="group" aria-label={uninstalled ? t('hosts.remove.confirmLabel') : t('hosts.revoke.confirmLabel')}>
      <p>{uninstalled ? t('hosts.remove.confirm', { name: host.name }) : t('hosts.revoke.confirm', { name: host.name })}</p>
      <Button disabled={revoking} onClick={() => void revoke()}>{revoking ? t('hosts.revoke.revoking') : uninstalled ? t('hosts.remove.confirmAction') : t('hosts.revoke.confirmAction')}</Button>
      <Button disabled={revoking} onClick={() => setConfirming(false)}>{t('common.cancel')}</Button>
    </div> : null}
    {failure ? <p className="lab-control-note" role="alert">{failure}</p> : null}
  </>;
}

/** The Host select of the sessions panels: the connected Host, a filter, its environment and the creation allowance. */
export function HostPairing({ selectedHostId, selectionLocked, onSelect, hosts, hostError, onRetryHosts, onNewSession, onOpenComputer, readStatus, compact = false }: {
  /** Reads a computer's status, for the load word beside its name in the select. */
  readStatus?(hostId: string): Promise<HostStatus>;
  compact?: boolean;
  selectedHostId: string; selectionLocked?: boolean; onSelect(host: RemoteHost): void; hosts: RemoteHost[]; hostError?: string; onRetryHosts(): void; onNewSession?(): void; onOpenComputer?(hostId: string): void;
}) {
  const t = useTranslate();
  const [filter, setFilter] = useState('');
  const labels = hostLabels(hosts);
  const loads = useHostLoads(readStatus, hosts, true);
  const loadWord = (id: string) => loads[id] ? t(`hosts.load.${loads[id]}`) : undefined;
  const matchingHosts = hosts.filter(host => matchesHostEnvironment(host, filter));
  const selectedHost = hosts.find(host => host.id === selectedHostId);
  const quota = selectedHost?.sessionQuota;
  const quotaExhausted = quota !== undefined && quota.used >= quota.limit;
  useFeedbackToast(t('hosts.toast.connection'), hostError);

  const hostFilter = <>
    <label htmlFor="host-environment-filter">{t('hosts.picker.filterLabel')}</label>
    <TextInput id="host-environment-filter" type="search" value={filter} disabled={selectionLocked}
      placeholder={t('hosts.picker.filterPlaceholder')} autoComplete="off" spellCheck={false}
      onChange={event => setFilter(event.target.value)} />
    {filter.trim() ? <small role="status">{matchingHosts.length ? t('hosts.picker.matching', { count: matchingHosts.length }) : t('hosts.picker.noMatch')}</small> : null}
  </>;
  const environment = selectedHost ? <HostStatusLine host={selectedHost} {...(onOpenComputer ? { onOpenComputer } : {})} /> : null;

  return <section className={`lab-host-pairing${compact ? ' lab-host-pairing-compact' : ''}`} aria-label={t('hosts.picker.label')}>
    <div className="lab-directory-heading"><h2>{t('hosts.picker.title')}</h2><Button size="small" variant="plain" onClick={onRetryHosts}>{t('hosts.picker.retry')}</Button></div>
    {!compact ? hostFilter : null}
    <label className={compact ? 'agent-visually-hidden' : undefined} htmlFor="remote-host">{t('hosts.picker.connected')}</label>
    <Select id="remote-host" title={selectedHost ? hostDisplayLabel(selectedHost, t, labels.get(selectedHost.id), loadWord(selectedHost.id)) : undefined} value={selectedHostId} disabled={selectionLocked} onChange={(event) => { const host = hosts.find((item) => item.id === event.target.value); if (host) onSelect(host); }}>
      {hosts.length > 0 && !selectedHost ? <option value={selectedHostId}>{t('hosts.picker.select')}</option> : null}
      {selectedHost && !matchingHosts.includes(selectedHost) ? <option value={selectedHost.id} disabled>{t('hosts.picker.filteredOut', { name: selectedHost.name })}</option> : null}
      {hosts.length ? matchingHosts.map((host) => <option key={host.id} value={host.id} {...(loads[host.id] ? { 'data-load': loads[host.id] } : {})}>{hostDisplayLabel(host, t, labels.get(host.id), loadWord(host.id))}</option>) : <option value={selectedHostId}>{t('hosts.picker.none')}</option>}
    </Select>
    {compact ? <details className="lab-host-disclosure"><summary>{t('hosts.picker.disclosure')}{filter.trim() ? <span>{t('hosts.picker.filtered')}</span> : null}</summary><div>{hostFilter}{environment}</div></details> : environment}
    {quota ? <p className="lab-control-note" role="status">{t('hosts.picker.quota', { used: quota.used, limit: quota.limit })}{quotaExhausted ? ` ${t('hosts.picker.quotaReached')}` : ''}</p> : null}
    {onNewSession ? <Button disabled={quotaExhausted} onClick={onNewSession}>{t('hosts.picker.newSession')}</Button> : null}
    {hostError ? <p className="lab-control-note" role="alert">{hostError}</p> : null}
  </section>;
}
