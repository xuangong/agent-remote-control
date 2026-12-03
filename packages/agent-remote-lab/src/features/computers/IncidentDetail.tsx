import { useContext, type ReactNode } from 'react';
import type { RelayRequestLeg, SessionIncident } from '@orchardworks/agent-remote-protocol';
import type { MessageKey } from '@orchardworks/agent-client';
import { DataTable, Disclosure } from '@orchardworks/agent-client-web/primitives';
import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import { formatReportTime } from './host-figures.js';
import { formatDuration, incidentCodeWords, incidentStageWords } from './incident-words.js';

type Row = readonly [label: string, value: ReactNode];
const facts = (rows: readonly (Row | undefined | false)[]) => rows.filter((row): row is Row => !!row);
const Facts = ({ rows }: { rows: readonly Row[] }) => rows.length ? <dl className="lab-host-facts">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl> : null;
const Section = ({ title, children }: { title: string; children: ReactNode }) => <section className="lab-incident-section"><h3 className="lab-incident-heading">{title}</h3>{children}</section>;

/**
 * One recorded problem, readable: what happened and where it stopped, the time each stage took, what it waited on, who owned the session,
 * the native process and other writers, the recent disconnects, the extension changes, versions and machine load, and the Relay's leg of
 * the same request when there is one. The Controller keeps no content, so nothing here quotes a conversation.
 */
export function IncidentDetail({ incident, leg }: { incident: SessionIncident; leg?: RelayRequestLeg | undefined }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  const k = (key: string) => `settings.computer.incidents.${key}` as MessageKey;
  const yesNo = (value: boolean) => t(k(value ? 'yes' : 'no'));
  const { session, nativeProcess: process, extensions, provider, machine } = incident;
  const changed = extensions ? ([['added', extensions.added], ['removed', extensions.removed], ['changed', extensions.changed]] as const).filter(([, names]) => names.length) : [];
  return <div className="lab-incident-detail">
    <p className="lab-incident-summary">{incidentCodeWords(incident.code, locale, t)}</p>
    <Facts rows={facts([
      [t(k('field.when')), formatReportTime(incident.capturedAt, locale)],
      [t(k('field.trigger')), t(k(`trigger.${incident.trigger}`))],
      incident.operation && [t(k('field.operation')), t(k(`operation.${incident.operation}`))],
      incident.providerId && [t(k('field.provider')), incident.providerId],
      incident.requestId && [t(k('field.requestId')), incident.requestId],
      incident.totalMs !== undefined && [t(k('field.total')), formatDuration(incident.totalMs)],
      incident.repeats > 0 && [t(k('field.repeats')), String(incident.repeats + 1)],
    ])} />
    {incident.stages.length ? <Section title={t(k('heading.stages'))}>
      <DataTable caption={t(k('heading.stages'))} rowKey={stage => `${stage.name}-${stage.startedAtMs}`} rows={incident.stages} collapse="scroll" columns={[
        { key: 'name', header: t(k('column.stage')), render: stage => incidentStageWords(stage.name, t) },
        { key: 'startedAtMs', header: t(k('column.started')), numeric: true, render: stage => `+${formatDuration(stage.startedAtMs)}` },
        { key: 'durationMs', header: t(k('column.duration')), numeric: true, render: stage => formatDuration(stage.durationMs) },
        { key: 'outcome', header: t(k('column.outcome')), render: stage => t(k(`outcome.${stage.outcome}`)) },
      ]} />
    </Section> : null}
    {incident.pendingWaits.length ? <Section title={t(k('heading.waits'))}>
      <Facts rows={incident.pendingWaits.map(wait => [wait.label, [t(k('wait.age'), { age: formatDuration(wait.ageMs) }), wait.deadlineMs !== undefined ? t(k('wait.deadline'), { deadline: formatDuration(wait.deadlineMs) }) : undefined, wait.overdue ? t(k('wait.overdue')) : undefined].filter(Boolean).join(' · ')] as const)} />
    </Section> : null}
    {session ? <Section title={t(k('heading.session'))}><Facts rows={facts([
      session.ownership && [t(k('session.owner')), t(k(session.ownership.kind === 'controller' ? 'session.ownerController' : 'session.ownerNative'))],
      session.ownership && [t(k('session.generation')), session.ownership.generation],
      session.handoff && [t(k('session.handoff')), session.handoff],
      session.releasing !== undefined && [t(k('session.releasing')), yesNo(session.releasing)],
      session.startBackoff !== undefined && [t(k('session.backoff')), yesNo(session.startBackoff)],
      session.uncertain !== undefined && [t(k('session.uncertain')), yesNo(session.uncertain)],
      [t(k('session.interactions')), String(session.pendingInteractionIds.length)],
    ])} /></Section> : null}
    {process ? <Section title={t(k('heading.process'))}><Facts rows={facts([
      [t(k('process.state')), t(k(process.alive ? 'process.running' : 'process.exited'))],
      process.pid !== undefined && [t(k('process.pid')), String(process.pid)],
      process.ageMs !== undefined && [t(k('process.age')), formatDuration(process.ageMs)],
      process.exitCode !== undefined && [t(k('process.exitCode')), String(process.exitCode)],
      process.signal && [t(k('process.signal')), process.signal],
      process.children.length > 0 && [t(k('process.children')), process.children.map(child => t(k('writer'), { command: child.command, pid: child.pid })).join(', ')],
    ])} /></Section> : null}
    {incident.otherWriters?.length ? <Section title={t(k('heading.writers'))}><Facts rows={incident.otherWriters.map(writer => [t(k('writer'), { command: writer.command, pid: writer.pid }), writer.ageMs !== undefined ? formatDuration(writer.ageMs) : ''] as const)} /></Section> : null}
    {incident.uplinkDisconnects.length ? <Section title={t(k('heading.disconnects'))}><Facts rows={incident.uplinkDisconnects.map(disconnect => [formatReportTime(disconnect.at, locale), disconnect.reason] as const)} /></Section> : null}
    {changed.length ? <Section title={t(k('heading.extensions'))}><Facts rows={changed.map(([kind, names]) => [t(k(`extension.${kind}`)), names.join(', ')] as const)} /></Section> : null}
    <Section title={t(k('heading.versions'))}><Facts rows={facts([
      [t(k('version.controller')), incident.controller.version],
      provider?.version && [t(k('version.provider')), provider.version],
      provider?.path && [t(k('version.path')), provider.path],
    ])} /></Section>
    <Section title={t(k('heading.machine'))}><Facts rows={facts([
      machine.loadAverage.length > 0 && [t(k('machine.load')), machine.loadAverage.join(' · ')],
      [t(k('machine.freeMemory')), `${Math.round(machine.freeMemoryRatio * 100)}%`],
      [t(k('machine.controllerMemory')), `${Math.round(machine.controllerRssBytes / 2 ** 20)} MB`],
    ])} /></Section>
    {leg ? <Section title={t(k('heading.leg'))}>
      <Facts rows={[[t(k('leg.outcome')), t(k(`leg.outcome.${leg.outcome}`))], [t(k('leg.kind')), leg.kind], ...leg.events.map(event => [`+${formatDuration(event.atMs)}`, [event.event, event.status, event.code].filter(value => value !== undefined).join(' · ')] as const)]} />
    </Section> : null}
    {incident.timeline.length ? <Disclosure summary={t(k('heading.timeline'))}>
      <Facts rows={incident.timeline.map(entry => [`+${formatDuration(entry.atMs)}`, entry.event] as const)} />
    </Disclosure> : null}
  </div>;
}
