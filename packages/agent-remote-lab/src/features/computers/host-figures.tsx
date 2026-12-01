import { Fragment, type ReactNode } from 'react';
import type { HostStatus } from '@orchardworks/agent-remote-protocol';
import { useTranslate } from '@orchardworks/agent-client-web/react';

/** A figure at or above this share of its total is shown as a warning. */
const WARNING_SHARE = 0.9;
const GiB = 2 ** 30, TiB = 2 ** 40;

/** Sizes in binary units, as `df -h` and Activity Monitor count them, with one decimal. */
export function formatBytes(value: number): string {
  return value >= TiB ? `${(value / TiB).toFixed(1)} TB` : `${(value / GiB).toFixed(1)} GB`;
}
/** "14.2 / 24.0 GB" when both share a unit, otherwise "432.0 GB / 1.9 TB". */
export function usageText(used: number, total: number): string {
  const [usedText, totalText] = [formatBytes(used), formatBytes(total)];
  const unit = totalText.slice(-2);
  return usedText.endsWith(unit) ? `${usedText.slice(0, -3)} / ${totalText}` : `${usedText} / ${totalText}`;
}
/** Megabytes under a gigabyte, so a small process does not read as 0.0 GB. */
export const processBytes = (value: number) => value >= GiB ? formatBytes(value) : `${Math.max(1, Math.round(value / 2 ** 20))} MB`;
/** How many of the processes that use the most memory a card lists. */
export const PROCESS_ROWS = 5;
export const lastSegment = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

export function Meter({ label, name, value, total, text, title }: { label: string; name?: string; value: number; total: number; text: string; title?: string }) {
  const share = total > 0 ? Math.min(1, value / total) : 0, percent = Math.round(share * 100);
  return <div className="lab-host-meter" role="meter" aria-label={name ?? label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
    title={title} data-warning={share >= WARNING_SHARE || undefined}>
    <div className="lab-host-meter-line"><span>{label}</span><span className="lab-host-meter-value">{text}</span></div>
    <div className="lab-host-bar" aria-hidden="true"><i style={{ width: `${percent}%` }} /></div>
  </div>;
}

/** A meter's label with an empty bar and no value: it holds the row's place until the Host's reading arrives, and has the real row's height. */
export function PendingMeter({ label }: { label: string }) {
  return <div className="lab-host-meter" data-pending aria-hidden="true">
    <div className="lab-host-meter-line"><span>{label}</span><span className="lab-host-meter-value">&nbsp;</span></div>
    <div className="lab-host-bar"><i style={{ width: 0 }} /></div>
  </div>;
}

/** The sessions line with no figures yet: it holds the row's place, at the real row's height, until the Host's reading arrives. */
export function PendingSessions() {
  const t = useTranslate();
  return <div className="lab-host-sessions" data-pending aria-hidden="true"><strong>&ndash;</strong> <span>{t('hosts.sessionNoun', { count: 2 })}</span> <small>&nbsp;</small></div>;
}

/** The open sessions as a count, then by state, with the ones that need their owner stressed. */
export function Sessions({ sessions }: { sessions: HostStatus['sessions'] }) {
  const t = useTranslate();
  const total = sessions.running + sessions.waiting + sessions.idle + sessions.failed;
  const parts: ReactNode[] = [sessions.running ? t('hosts.sessionsWorking', { count: sessions.running }) : null, sessions.waiting ? <em>{t('hosts.sessionsNeedYou', { count: sessions.waiting })}</em> : null,
    sessions.idle ? t('hosts.sessionsIdle', { count: sessions.idle }) : null, sessions.failed ? t('hosts.sessionsFailed', { count: sessions.failed }) : null].filter(part => part !== null);
  return <div className="lab-host-sessions">
    <strong>{total}</strong> <span>{t('hosts.sessionNoun', { count: total })}</span>
    {parts.length ? <> <small>{parts.map((part, index) => <Fragment key={index}>{index ? ' · ' : null}{part}</Fragment>)}</small></> : null}
  </div>;
}

/** What uses this machine: the Controller's heaviest processes, as the Host reported them with its status. */
export function Processes({ processes }: { processes: NonNullable<HostStatus['processes']> }) {
  const t = useTranslate();
  return <div className="lab-host-processes">
    <h4>{t('hosts.processes')}</h4>
    <ul>{processes.slice(0, PROCESS_ROWS).map((process, index) => <li key={index} data-kind={process.kind}>
      <span className="lab-host-process-name" title={process.label} translate="no">{process.label}</span><small>{t(`hosts.processKind.${process.kind}`)}</small>
      <span className="lab-host-process-figure">{Math.round(process.cpu * 100)}%</span><span className="lab-host-process-figure">{processBytes(process.memory)}</span>
    </li>)}</ul>
  </div>;
}

/** A moment as this reader's language writes it, for when a figure was sampled or recorded. */
export const formatReportTime = (at: number, locale: string) => new Date(at).toLocaleString(locale);
