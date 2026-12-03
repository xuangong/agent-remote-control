// The error a conversation shows for a session that did not open, with its "Report this problem" action, over an in-memory report service and no Relay.
// `?capable=0` is a Host whose Controller records no incidents. The reports the page sent are kept in `window.sentReports`.
import { createRoot } from 'react-dom/client';
import { LocaleProvider } from '@orchardworks/agent-client-web/react';
import { bindLanguage } from '@orchardworks/agent-client-web/browser';
import { DirectoryError } from '../../src/kernel/directory-client.js';
import { IncidentReportContext } from '../../src/kernel/incident-report.js';
import type { RemoteHost } from '../../src/kernel/remote-host.js';
import { SessionConnectionNotice, sessionConnectionFailure } from '../../src/kernel/SessionConnectionNotice.js';
import '../../src/ui/tokens.css';
import '../../src/app.css';
import '../../src/session-view-styles';
import './orchard-primitives.css';

declare global { interface Window { sentReports: unknown[] } }
window.sentReports = [];
const capable = new URLSearchParams(location.search).get('capable') !== '0';
const host: RemoteHost = { id: 'mac', name: 'Studio Mac', online: true, access: 'owner', ...(capable ? { incidents: true as const } : {}) };
const reporting = { hosts: [host], service: { reportIncident: async (_hostId: string, report: { requestId: string }) => {
  window.sentReports.push(report);
  return { id: 'inc-m1abc2de-7f3a', trigger: 'manual' as const, capturedAt: 1, code: 'manual_report', requestId: report.requestId, repeats: 0 };
} } };
const failure = Object.assign(new DirectoryError('The native runtime did not answer.', 'native_resume_timeout', 504, 'req-7c1f2a9e-0b3d-4e55-9a10-3f2b6c8d1e44'), { hostId: 'mac' });
createRoot(document.getElementById('root')!).render(<LocaleProvider language={bindLanguage(document, localStorage, window)}>
  <IncidentReportContext.Provider value={reporting}><div style={{ maxWidth: 480 }}><SessionConnectionNotice notice={sessionConnectionFailure(failure, false)} /></div></IncidentReportContext.Provider></LocaleProvider>);
