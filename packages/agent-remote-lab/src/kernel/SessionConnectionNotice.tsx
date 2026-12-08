import { useContext, type ReactNode } from 'react';
import { errorWords, translator, type MessageKey, type Translate } from '@orchardworks/agent-client';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { NativeDaemonRecovery } from './NativeSessionCommands.js';
import { DirectoryError } from './directory-client.js';
import { EndStuckProcess, ReportProblem } from './incident-report.js';
import { HostUninstallationsContext } from './host-uninstallations.js';

export interface SessionConnectionMessage {
  operation?: string;
  tone: 'status' | 'alert';
  message: string;
  code?: string;
  status?: number;
  requestId?: string;
  /** The Host the failed request was sent to, for reporting the problem to its owner. */
  hostId?: string;
  /** The provider the failed request named. */
  providerId?: string;
  /** The message again with the computer and the coding agent named, for a failure code this page has words for. */
  words?(names: { host?: string; provider?: string }): string;
  /** The original failure text when a plain-language description replaces it. */
  detail?: string;
  /** The session succession error this notice already explains; its retry belongs here. */
  successionError?: string;
  /** The session the failed open was for, so its stuck native process can be ended from the notice. */
  session?: { providerId: string; nativeSessionId: string };
}

const FAILURE_CODES = ['native_unresponsive', 'native_sandbox_unavailable', 'native_session_owned', 'native_owner_changed', 'native_stop_unconfirmed', 'resume_rejected', 'session_attach_failed', 'session_extensions_mismatch', 'provider_unavailable'] as const;
const failureKey = (code: string | undefined): MessageKey | undefined => code && (FAILURE_CODES as readonly string[]).includes(code) ? `sessions.failure.${code}` as MessageKey : undefined;

export function sessionConnectionFailure(error: unknown, retrying: boolean, t: Translate = translator('en')): SessionConnectionMessage {
  const detail = error instanceof DirectoryError ? error : undefined;
  const code = detail?.code;
  const waiting = ['session_attach_timeout', 'session_attach_wait_timeout', 'host_timeout', 'host_offline', 'host_reconnecting', 'host_reconnected', 'host_busy', 'host_backpressure'].includes(code ?? '');
  const descriptions: Readonly<Record<string, MessageKey>> = {
    session_attach_timeout: 'sessions.connection.attachTimeout',
    session_attach_wait_timeout: 'sessions.connection.attachWaitTimeout',
    host_timeout: 'sessions.connection.hostTimeout',
    host_offline: 'sessions.connection.hostOffline',
    host_reconnecting: 'sessions.connection.hostReconnecting',
    host_reconnected: 'sessions.connection.hostReconnected',
    host_busy: 'sessions.connection.hostBusy',
    host_backpressure: 'sessions.connection.hostBackpressure',
    native_file_limit: 'sessions.connection.nativeFileLimit',
    native_runtime_unavailable: 'sessions.connection.nativeUnavailable',
    native_resume_timeout: 'sessions.connection.nativeResumeTimeout',
    native_history_timeout: 'sessions.connection.nativeHistoryTimeout',
    native_request_timeout: 'sessions.connection.nativeRequestTimeout',
    session_binding_unavailable: 'sessions.connection.bindingUnavailable',
  };
  const key = failureKey(code);
  const words = key ? (names: { host?: string; provider?: string }) => t(key, { host: names.host ?? t('sessions.failure.thisComputer'), provider: names.provider ?? t('sessions.failure.theAgent') }) : undefined;
  const description = words ? words({}) : code && Object.hasOwn(descriptions, code) ? t(descriptions[code]!) : errorWords(error, t, 'sessions.connection.openFailed');
  const said = errorWords(error, t);
  const original = said.trim() && said !== description ? said : undefined;
  return { tone: waiting ? 'status' : 'alert',
    message: retrying ? t('sessions.connection.retrying', { message: description }) : waiting ? t('sessions.connection.waitAndReopen', { message: description }) : description,
    code, status: detail?.status, requestId: detail?.requestId, ...(detail?.hostId ? { hostId: detail.hostId } : {}), ...(detail?.providerId ? { providerId: detail.providerId } : {}), ...(words ? { words } : {}), ...(original ? { detail: original } : {}) };
}

export function SessionConnectionNotice({ notice, action }: { notice: SessionConnectionMessage; action?: ReactNode }) {
  const t = useTranslate();
  const host = useContext(HostUninstallationsContext).hostPlace?.(notice.hostId ?? '');
  const provider = notice.providerId ? host?.providers?.[notice.providerId] : undefined;
  // Words that name the computer and the agent say so themselves; any other failure gets the computer named after it.
  const named = notice.words && host ? notice.words({ host: host.label, ...(provider ? { provider } : {}) }) : undefined;
  return <div className="lab-session-notice lab-control-note">
    <p role={notice.tone}>{named ?? notice.message}{host && !notice.words ? <> <span className="lab-session-notice-host" data-notice-host>{t('client.notice.onHost', { host: host.label })}</span></> : null}</p>
    {action}
    <EndStuckProcess code={notice.code} {...(notice.hostId ? { hostId: notice.hostId } : {})} {...(notice.session ? { session: notice.session } : {})} />
    <ReportProblem {...(notice.hostId ? { hostId: notice.hostId } : {})} {...(notice.requestId ? { requestId: notice.requestId } : {})} />
    {notice.code === 'native_file_limit' ? <NativeDaemonRecovery /> : null}
    {notice.code || notice.status || notice.requestId || notice.detail ? <details>
      <summary>{t('sessions.connection.details')}</summary>
      <dl>
        <dt>{t('sessions.connection.operation')}</dt><dd>{notice.operation ?? t('sessions.connection.openExisting')}</dd>
        {notice.code ? <><dt>{t('sessions.connection.code')}</dt><dd>{notice.code}</dd></> : null}
        {notice.status ? <><dt>{t('sessions.connection.httpStatus')}</dt><dd>{notice.status}</dd></> : null}
        {notice.requestId ? <><dt>{t('sessions.connection.requestId')}</dt><dd>{notice.requestId}</dd></> : null}
        {notice.detail ? <><dt>{t('sessions.connection.detail')}</dt><dd>{notice.detail}</dd></> : null}
      </dl>
    </details> : null}
  </div>;
}

/** Shown in place of a session the Host confirmed missing; the view itself is then empty and can hold another session. */
export function MissingSessionNote({ title, host }: { title: string; host: string }) {
  const t = useTranslate();
  return <p className="lab-missing-session-note">{t('sessions.connection.missing', { title, host })}</p>;
}
