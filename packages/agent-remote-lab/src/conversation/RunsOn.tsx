import { useContext } from 'react';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { HostUninstallationsContext } from '../kernel/host-uninstallations.js';
import { Button } from '../ui/Button.js';

const shortId = (id: string) => id.length > 13 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;

/** The name of the computer a conversation runs on, its system beside it; a link to that computer's page when the page has one. */
export function RunsOnValue({ hostId, fallback }: { hostId: string; fallback?: string }) {
  const t = useTranslate();
  const { hostPlace, openComputer } = useContext(HostUninstallationsContext);
  const place = hostPlace?.(hostId);
  const label = place?.label ?? fallback ?? shortId(hostId);
  const name = place && openComputer
    ? <Button size="small" variant="plain" className="lab-runs-on-link" aria-label={t('hosts.runsOn.open', { host: label })} onClick={() => openComputer(hostId)}>{label}</Button>
    : label;
  return <>{name}{place?.system ? ` · ${place.system}` : ''}</>;
}

/** "Runs on: Mac mini · macOS 26", one line for a conversation's menu or details. */
export function RunsOn({ hostId, fallback }: { hostId: string; fallback?: string }) {
  const t = useTranslate();
  return <p className="lab-runs-on" data-runs-on>{t('hosts.runsOn.line')} <RunsOnValue hostId={hostId} {...(fallback ? { fallback } : {})} /></p>;
}
