import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { LocaleContext } from '@orchardworks/agent-client-web/react';
import { render } from '../test/setup.js';
import { DirectoryError } from './directory-client.js';
import { IncidentReportContext, ReportProblem, useStaleInteractionReport, type IncidentReporting } from './incident-report.js';
import type { AgentInteractionRequest } from '@orchardworks/agent-remote-protocol';
import type { RemoteHost } from './remote-host.js';
import { SessionConnectionNotice, sessionConnectionFailure } from './SessionConnectionNotice.js';

const capable: RemoteHost = { id: 'studio', name: 'Studio', online: true, incidents: true, access: 'owner' };
const summary = { id: 'inc-m1abc2de-7f3a', trigger: 'manual' as const, capturedAt: 1, code: 'manual_report', repeats: 0 };
const withReporting = (reporting: IncidentReporting, node: React.ReactNode, locale: 'en' | 'zh' = 'en') => <LocaleContext.Provider value={locale}><IncidentReportContext.Provider value={reporting}>{node}</IncidentReportContext.Provider></LocaleContext.Provider>;
const reporter = (reportIncident: IncidentReporting['service']['reportIncident'] = vi.fn(async () => summary)): IncidentReporting => ({ hosts: [capable], service: { reportIncident } });
const action = (container: HTMLElement) => container.querySelector<HTMLButtonElement>('button.lab-session-report')!;

it('sends the request id of the failed open, and nothing else, then confirms with the record the owner can find', async () => {
  const reportIncident = vi.fn(async (_hostId: string, _report: unknown) => summary);
  const container = await render(withReporting(reporter(reportIncident), <ReportProblem hostId="studio" requestId="req-one" />));
  expect(action(container).textContent).toBe('Report this problem');
  await act(async () => action(container).click());
  expect(reportIncident).toHaveBeenCalledTimes(1);
  expect(reportIncident.mock.calls[0]![0]).toBe('studio');
  const payload = reportIncident.mock.calls[0]![1] as Record<string, unknown>;
  expect(payload).toEqual({ requestId: 'req-one' });
  expect(Object.keys(payload).every(key => key === 'requestId' || key === 'sessionRef')).toBe(true);
  expect(container.querySelector('[role="status"]')?.textContent).toBe('Reported. Reference: inc-m1abc2de-7f3a');
  expect(container.querySelector('button.lab-session-report')).toBeNull();
});

it('reports once however often it is pressed while the report is on its way', async () => {
  let finish!: (value: typeof summary) => void;
  const reportIncident = vi.fn(() => new Promise<typeof summary>(resolve => { finish = resolve; }));
  const container = await render(withReporting(reporter(reportIncident), <ReportProblem hostId="studio" requestId="req-one" />));
  await act(async () => { action(container).click(); action(container).click(); });
  expect(reportIncident).toHaveBeenCalledTimes(1);
  expect(action(container).disabled).toBe(true);
  await act(async () => finish(summary));
});

it('says why a report failed and lets the person try again', async () => {
  const reportIncident = vi.fn().mockRejectedValueOnce(new Error('Host disconnected')).mockResolvedValueOnce(summary);
  const container = await render(withReporting(reporter(reportIncident), <ReportProblem hostId="studio" requestId="req-one" />));
  await act(async () => action(container).click());
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Host disconnected');
  await act(async () => action(container).click());
  expect(container.querySelector('[role="status"]')?.textContent).toContain('inc-m1abc2de-7f3a');
});

it('is disabled, with its reason, for a Host that is an older Controller or is lent to the reader', async () => {
  for (const host of [{ ...capable, incidents: undefined }, { ...capable, access: 'shared' as const }]) {
    const reportIncident = vi.fn(async () => summary);
    const container = await render(withReporting({ hosts: [host], service: { reportIncident } }, <ReportProblem hostId="studio" requestId="req-one" />));
    expect(action(container).disabled).toBe(true);
    expect(container.textContent).toContain('needs a Controller update');
    await act(async () => action(container).click());
    expect(reportIncident).not.toHaveBeenCalled();
  }
});

it('offers nothing without a request id, without a Host or where the page has no way to report', async () => {
  expect((await render(withReporting(reporter(), <ReportProblem hostId="studio" />))).textContent).toBe('');
  expect((await render(withReporting(reporter(), <ReportProblem requestId="req-one" />))).textContent).toBe('');
  expect((await render(<ReportProblem hostId="studio" requestId="req-one" />)).textContent).toBe('');
  expect((await render(withReporting({ hosts: [], service: {} }, <ReportProblem hostId="studio" requestId="req-one" />))).textContent).toBe('');
});

it('says the action and its confirmation in Chinese', async () => {
  const container = await render(withReporting(reporter(), <ReportProblem hostId="studio" requestId="req-one" />, 'zh'));
  expect(action(container).textContent).toBe('报告这个问题');
  await act(async () => action(container).click());
  expect(container.querySelector('[role="status"]')?.textContent).toBe('已报告。编号：inc-m1abc2de-7f3a');
});

it('shows the action on a failed open of a Host with the request id the failure kept', async () => {
  const error = Object.assign(new DirectoryError('The Host did not answer.', 'host_timeout', 504, 'req-kept'), { hostId: 'studio' });
  const notice = sessionConnectionFailure(error, false);
  expect(notice).toMatchObject({ hostId: 'studio', requestId: 'req-kept' });
  const reportIncident = vi.fn(async (_hostId: string, _report: unknown) => summary);
  const container = await render(withReporting(reporter(reportIncident), <SessionConnectionNotice notice={notice} />));
  await act(async () => action(container).click());
  expect(reportIncident).toHaveBeenCalledWith('studio', { requestId: 'req-kept' });
});

describe('a refused answer to a request that waits for the person', () => {
  const request: AgentInteractionRequest = { kind: 'tool_approval', requestId: 'claude:toolu_01:abc', toolCallId: 'call-1', toolName: 'Bash', summary: 'Run', detail: { type: 'shell', command: 'pwd' }, allowedDecisions: ['allow'], allowScopes: ['once'] };
  type Refusal = Parameters<ReturnType<typeof useStaleInteractionReport>>[0];
  let refuse!: (refusal: Refusal) => void;
  function Probe({ hostId }: { hostId?: string }) { refuse = useStaleInteractionReport(hostId, 'agent-1'); return null; }

  it('is reported once for the request with ids only: who refused, which requests the page held, and whether the card was shown', async () => {
    const reportIncident = vi.fn(async (_hostId: string, _report: unknown) => summary);
    await render(withReporting(reporter(reportIncident), <Probe hostId="studio" />));
    await act(async () => { refuse({ request, refusedBy: 'page', clientHeld: [], held: ['claude:toolu_01:abc'] }); refuse({ request, refusedBy: 'controller', held: [] }); });
    expect(reportIncident).toHaveBeenCalledTimes(1);
    const [hostId, payload] = reportIncident.mock.calls[0]! as [string, Record<string, unknown>];
    expect(hostId).toBe('studio');
    expect(payload).toMatchObject({ agentId: 'agent-1', interaction: { interactionId: 'claude:toolu_01:abc', refusedBy: 'page', pageHeld: [], shown: true } });
    expect(typeof payload.requestId).toBe('string');
    expect(JSON.stringify(payload)).not.toContain('pwd');
  });

  it('sends nothing to a computer that cannot take reports or is lent to the reader', async () => {
    const reportIncident = vi.fn(async () => summary);
    const lent: IncidentReporting = { hosts: [{ ...capable, access: 'shared' }, { ...capable, id: 'old', incidents: undefined }], service: { reportIncident } };
    await render(withReporting(lent, <Probe hostId="studio" />));
    await act(async () => refuse({ request, refusedBy: 'controller', held: [request.requestId] }));
    await render(withReporting(lent, <Probe hostId="old" />));
    await act(async () => refuse({ request, refusedBy: 'controller', held: [request.requestId] }));
    expect(reportIncident).not.toHaveBeenCalled();
  });
});
