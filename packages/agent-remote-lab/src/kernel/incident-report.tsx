import { createContext, useCallback, useContext, useRef, useState } from 'react';
import type { AgentInteractionRequest, SyncSlow } from '@orchardworks/agent-remote-protocol';
import { errorWords } from '@orchardworks/agent-client';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { EndProcess } from './EndProcess.js';
import { Button } from '../ui/Button.js';
import type { HostPairingService, RemoteHost } from './remote-host.js';

/** What a conversation needs to report a problem: the Hosts the page knows and the way to send a report to one of them. */
export interface IncidentReporting { readonly hosts: readonly RemoteHost[]; readonly service: Pick<HostPairingService, 'reportIncident' | 'endProcess'> }
export const IncidentReportContext = createContext<IncidentReporting | undefined>(undefined);

type Progress = { state: 'idle' } | { state: 'sending' } | { state: 'sent'; reference: string } | { state: 'failed'; message: string };

/**
 * "Report this problem" under an error of a session open: it sends the request id the page showed for that open to the Host's owner as a
 * manual report, and nothing the person typed. It confirms with the reference the owner finds in Recent problems. A Host that is an older
 * Controller, or is lent to the reader, cannot take it, and the action says so instead of vanishing.
 */
export function ReportProblem({ hostId, requestId }: { hostId?: string; requestId?: string }) {
  const t = useTranslate();
  const reporting = useContext(IncidentReportContext);
  const [progress, setProgress] = useState<Progress>({ state: 'idle' });
  const sending = useRef(false);
  const host = hostId ? reporting?.hosts.find(candidate => candidate.id === hostId) : undefined;
  const report = reporting?.service.reportIncident?.bind(reporting.service);
  if (!hostId || !requestId || !host || !report) return null;
  if (progress.state === 'sent') return <p className="lab-session-report-note" role="status">{t('sessions.connection.reported', { id: progress.reference })}</p>;
  const capable = host.incidents === true && host.access !== 'shared';
  const send = async () => {
    if (!capable || sending.current) return;
    sending.current = true;
    setProgress({ state: 'sending' });
    try { const sent = await report(hostId, { requestId }); setProgress({ state: 'sent', reference: sent.id }); }
    catch (error) { setProgress({ state: 'failed', message: errorWords(error, t, 'sessions.connection.reportFailed') }); }
    finally { sending.current = false; }
  };
  return <div className="lab-session-report-line">
    <Button size="small" className="lab-session-report" disabled={!capable || progress.state === 'sending'} onClick={() => void send()}>
      {t(progress.state === 'sending' ? 'sessions.connection.reporting' : 'sessions.connection.report')}</Button>
    {capable ? null : <small className="lab-session-report-note">{t('sessions.connection.reportUnavailable')}</small>}
    {progress.state === 'failed' ? <p className="lab-session-report-note" role="alert">{progress.message}</p> : null}
  </div>;
}

/**
 * Reports an answer that was refused as no longer pending, once for each request: which request, who refused it, and which requests the timeline and the
 * page's own check still held, so the Controller's record can set them beside what the session holds. Ids only; a Host that cannot take reports is not asked.
 */
export function useStaleInteractionReport(hostId: string | undefined, agentId: string | undefined) {
  const reporting = useContext(IncidentReportContext);
  const reported = useRef(new Set<string>());
  const host = hostId ? reporting?.hosts.find(candidate => candidate.id === hostId) : undefined;
  const report = reporting?.service.reportIncident?.bind(reporting.service);
  const capable = !!hostId && !!report && host?.incidents === true && host.access !== 'shared';
  return useCallback((refusal: { request: AgentInteractionRequest; refusedBy: 'page' | 'controller'; clientHeld?: readonly string[]; held: readonly string[] }) => {
    const id = refusal.request.requestId;
    if (!capable || reported.current.has(id)) return;
    reported.current.add(id);
    const ids = (list: readonly string[]) => list.slice(0, 20).map(value => value.slice(0, 200));
    void report!(hostId!, { requestId: crypto.randomUUID(), ...(agentId ? { agentId: agentId.slice(0, 200) } : {}),
      interaction: { interactionId: id.slice(0, 200), refusedBy: refusal.refusedBy, pageHeld: ids(refusal.clientHeld ?? refusal.held), shown: refusal.held.includes(id) } })
      .catch(() => { reported.current.delete(id); });
  }, [capable, report, hostId, agentId]);
}

/**
 * Reports a "Syncing…" that lasted too long, once per episode: how long it lasted and the stage it waited on (first page, attach or connection), the session's agent id and a fresh
 * request id. No content. A Host that cannot take reports is not asked.
 */
export function useSyncSlowReport(hostId: string | undefined, agentId: string | undefined) {
  const reporting = useContext(IncidentReportContext);
  const host = hostId ? reporting?.hosts.find(candidate => candidate.id === hostId) : undefined;
  const report = reporting?.service.reportIncident?.bind(reporting.service);
  const capable = !!hostId && !!report && host?.incidents === true && host.access !== 'shared';
  return useCallback((syncSlow: SyncSlow) => {
    if (!capable) return;
    void report!(hostId!, { requestId: crypto.randomUUID(), ...(agentId ? { agentId: agentId.slice(0, 200) } : {}), syncSlow }).catch(() => undefined);
  }, [capable, report, hostId, agentId]);
}

/** The failures of an open that a native process which stopped answering can cause. */
const STUCK_CODES: ReadonlySet<string> = new Set(['session_attach_timeout', 'session_attach_wait_timeout', 'native_resume_timeout', 'native_history_timeout', 'native_request_timeout', 'native_unresponsive', 'session_release_timeout', 'native_stop_unconfirmed']);

/**
 * "End its stuck process" under an error of a session open that a stuck native process can cause: it names the session by its address and the Controller ends only a process it started
 * for it, after asking in place. A Host that is an older Controller, or is lent to the reader, offers nothing.
 */
export function EndStuckProcess({ hostId, code, session }: { hostId?: string; code?: string; session?: { providerId: string; nativeSessionId: string } }) {
  const t = useTranslate();
  const reporting = useContext(IncidentReportContext);
  const host = hostId ? reporting?.hosts.find(candidate => candidate.id === hostId) : undefined;
  if (!hostId || !session || !code || !STUCK_CODES.has(code) || !host || !reporting || host.maintenance !== true || host.access === 'shared' || !reporting.service.endProcess) return null;
  return <div className="lab-session-report-line" data-action="end-process"><EndProcess host={host} service={reporting.service} target={{ address: `${hostId}/${session.providerId}/${session.nativeSessionId}` }} label={t('sessions.connection.endProcess')} /></div>;
}
