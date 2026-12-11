import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeRemoteHostUplinkMessage } from './remote-host-uplink.js';
import { isRelayRequestLeg, isSessionIncident, isSessionIncidentList, isSessionIncidentReport, isSessionIncidentStats, isSessionRequestId, SessionRequestSummary, summarizeIncident } from './session-incident.js';
import { Value } from '@sinclair/typebox/value';
import { sessionAttachFailure, sessionErrorWords } from './model/session-errors.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/session-incident.v1.json', import.meta.url), 'utf8'));

describe('session incident wire', () => {
  it('accepts the frozen fixture for each record', () => {
    expect(isSessionIncident(fixture.incident)).toBe(true);
    expect(isSessionIncidentList({ incidents: [fixture.summary] })).toBe(true);
    expect(isSessionIncidentStats(fixture.stats)).toBe(true);
    expect(isRelayRequestLeg(fixture.leg)).toBe(true);
    expect(isSessionIncidentReport(fixture.report)).toBe(true);
    expect(isSessionIncidentReport(fixture.staleReport)).toBe(true);
    expect(isSessionIncident(fixture.staleIncident)).toBe(true);
    expect(isSessionIncident(fixture.approvalRefusedIncident)).toBe(true);
    expect(isSessionIncident(fixture.disposeForcedIncident)).toBe(true);
    expect(isSessionIncident(fixture.hostFlappingIncident)).toBe(true);
    expect(isSessionIncidentReport(fixture.syncSlowReport)).toBe(true);
    expect(isSessionIncident(fixture.syncSlowIncident)).toBe(true);
    expect(isSessionIncidentReport(fixture.syncSlowTimedReport)).toBe(true);
    expect(isSessionIncidentReport(fixture.syncSlowOpenReport)).toBe(true);
    expect(Value.Check(SessionRequestSummary, fixture.request)).toBe(true);
  });
  it('refuses a stale-answer report that carries more than ids and a verdict', () => {
    expect(isSessionIncidentReport({ ...fixture.staleReport, interaction: { ...fixture.staleReport.interaction, response: { decision: 'allow' } } })).toBe(false);
    expect(isSessionIncidentReport({ ...fixture.staleReport, interaction: { ...fixture.staleReport.interaction, refusedBy: 'relay' } })).toBe(false);
  });
  it('refuses a slow-sync report that carries more than a duration and the stage it waited on', () => {
    expect(isSessionIncidentReport({ ...fixture.syncSlowReport, syncSlow: { ...fixture.syncSlowReport.syncSlow, stage: 'render' } })).toBe(false);
    expect(isSessionIncidentReport({ ...fixture.syncSlowReport, syncSlow: { ...fixture.syncSlowReport.syncSlow, text: 'hello' } })).toBe(false);
    expect(isSessionIncidentReport({ ...fixture.syncSlowReport, syncSlow: { ms: -1, stage: 'attach' } })).toBe(false);
    expect(isSessionIncident({ ...fixture.syncSlowIncident, syncSlow: { ...fixture.syncSlowIncident.syncSlow, title: 'x' } })).toBe(false);
    const timed = fixture.syncSlowTimedReport;
    expect(isSessionIncidentReport({ ...timed, syncSlow: { ...timed.syncSlow, spent: { ...timed.syncSlow.spent, render: 10 } } })).toBe(false);
    expect(isSessionIncidentReport({ ...timed, syncSlow: { ...timed.syncSlow, spent: { connection: 'slow' } } })).toBe(false);
    expect(isSessionIncidentReport({ ...timed, syncSlow: { ...timed.syncSlow, open: false } })).toBe(false);
  });
  it('refuses a flapping record that carries more than counts, a window and two timings', () => {
    expect(isSessionIncident({ ...fixture.hostFlappingIncident, flapping: { ...fixture.hostFlappingIncident.flapping, url: 'https://relay.example' } })).toBe(false);
    expect(isSessionIncident({ ...fixture.hostFlappingIncident, flapping: { ...fixture.hostFlappingIncident.flapping, byReason: [{ reason: 'x', count: -1 }] } })).toBe(false);
  });
  it('refuses a refused-approval record that carries more than a cause and whether a chain was found', () => {
    expect(isSessionIncident({ ...fixture.approvalRefusedIncident, approval: { ...fixture.approvalRefusedIncident.approval, command: 'ls' } })).toBe(false);
    expect(isSessionIncident({ ...fixture.approvalRefusedIncident, approval: { cause: 'someone', chainFound: true } })).toBe(false);
  });
  it('summarizes an incident to what the list shows', () => { expect(summarizeIncident(fixture.incident)).toEqual(fixture.summary); });
  it('refuses a field it was not written for, so content cannot ride in a record', () => {
    expect(isSessionIncident({ ...fixture.incident, prompt: 'hello' })).toBe(false);
    expect(isSessionIncident({ ...fixture.incident, session: { ...fixture.incident.session, env: { TOKEN: 'x' } } })).toBe(false);
    expect(isSessionIncident({ ...fixture.incident, nativeProcess: { ...fixture.incident.nativeProcess, args: ['--secret'] } })).toBe(false);
    expect(Value.Check(SessionRequestSummary, { ...fixture.request, text: 'hi' })).toBe(false);
  });
  it('bounds strings and lists', () => {
    expect(isSessionIncident({ ...fixture.incident, timeline: Array.from({ length: 41 }, () => ({ atMs: 0, event: 'x' })) })).toBe(false);
    expect(isSessionIncident({ ...fixture.incident, controller: { version: 'v'.repeat(201) } })).toBe(false);
  });
  it('takes a request id of letters, digits and hyphens up to 80', () => {
    expect(isSessionRequestId('req-7c1f2a9e')).toBe(true);
    expect(isSessionRequestId('a'.repeat(81))).toBe(false);
    expect(isSessionRequestId('req 1')).toBe(false);
    expect(isSessionRequestId(7)).toBe(false);
  });
  it('lets the Relay send the incident routes to a Host, reads without a body and the report with one', () => {
    const request = (method: string, path: string, body?: string) => decodeRemoteHostUplinkMessage(JSON.stringify({ uplinkVersion: 2, type: 'rpc_request', requestId: 'r1', method, path, ...(body === undefined ? {} : { body }) })).status;
    expect(request('GET', '/remote/incidents')).toBe('ok');
    expect(request('GET', '/remote/incidents/stats')).toBe('ok');
    expect(request('GET', `/remote/incidents/${fixture.incident.id}`)).toBe('ok');
    expect(request('POST', '/remote/incidents', JSON.stringify(fixture.report))).toBe('ok');
    expect(request('GET', '/remote/incidents/../catalog')).toBe('rejected');
    expect(request('POST', '/remote/incidents/stats', '{}')).toBe('rejected');
  });
});

describe('session failure words', () => {
  it.each(['process_spawn_failed', 'resume_rejected', 'release_timeout', 'close_timeout', 'relay_register_failed', 'native_owner_busy', 'native_unresponsive', 'open_hung', 'send_hung', 'send_failed', 'reported', 'native_exited'])('has English and Chinese words for %s', code => {
    const words = sessionErrorWords(code)!;
    expect(words.en).toMatch(/^[A-Z]/);
    expect(words.zh).toMatch(/[一-鿿]/);
  });
  it('knows no words for a code it was not given, and keeps the reader of the older generic answer', () => {
    expect(sessionErrorWords('something_else')).toBeUndefined();
    expect(sessionAttachFailure(JSON.stringify({ code: 'resume_rejected' }))).toMatchObject({ code: 'resume_rejected', error: sessionErrorWords('resume_rejected')!.en });
    expect(sessionAttachFailure(JSON.stringify({ code: 'brand_new' }))).toMatchObject({ code: 'session_attach_failed' });
  });
});
