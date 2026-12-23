import { errorWords, nativeChildFacts, idleFor, splitChildList, subSessionFacts, type ChildListFacts } from '@orchardworks/agent-client';
import { useContext, useRef, useState, type ReactNode } from 'react';
import type { AgentChildSession, TaskView } from '@orchardworks/agent-remote-protocol';
import { LocaleContext, useTranslate } from './locale.js';
import { EarlierChildren } from './EarlierChildren.js';
import { Button } from '../primitives/Button.js';

export type AgentChildSessionView = Pick<AgentChildSession, 'nativeSessionId' | 'title'> & Partial<AgentChildSession>;

export interface AgentChildSessionListProps {
  readonly children: readonly AgentChildSessionView[];
  readonly childrenFor?: (nativeSessionId: string) => readonly AgentChildSessionView[];
  readonly label?: string;
  readonly collapsible?: boolean;
  readonly onOpenChildSession?: (child: AgentChildSessionView) => void | Promise<void>;
  /** The time the list judges "recent" against; the page's clock by default. */
  readonly now?: number;
  /**
   * The sub-sessions the session started, from the Relay's Teams (the same list its presence counts). Given, the fold covers both kinds of delegated
   * work, grouped: sub-sessions, then subagents, each by the same rule, and its heading counts each kind.
   */
  readonly subSessions?: readonly TaskView[];
  /** Opens a sub-session's conversation; a row whose sub-session cannot be opened yet is shown without the action. */
  readonly onOpenSubSession?: (taskId: string) => void;
  readonly canOpenSubSession?: (taskId: string) => boolean;
}

const statusKeys = {
  starting: 'timeline.child.starting', idle: 'timeline.child.idle', running: 'timeline.child.running', waiting: 'timeline.child.waiting', failed: 'timeline.state.failed', closed: 'timeline.child.closed',
} as const satisfies Record<AgentChildSession['status'], string>;

/**
 * A conversation's subagents: by default those that need the person, work or ended within the last half hour, the most recent
 * activity first; the heading names what those do. Older ended ones wait behind "Earlier N", searchable by title.
 */
export function AgentChildSessionList({ children, childrenFor, label: labelProp, collapsible = false, onOpenChildSession, now = Date.now(), subSessions, onOpenSubSession, canOpenSubSession }: AgentChildSessionListProps) {
  const t = useTranslate(), locale = useContext(LocaleContext);
  const label = labelProp ?? t('timeline.child.label');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const inFlight = useRef(false);
  const [opening, setOpening] = useState<string>();
  const [failure, setFailure] = useState<string>();
  async function open(child: AgentChildSessionView): Promise<void> {
    if (!onOpenChildSession || inFlight.current) return;
    inFlight.current = true;
    setOpening(child.nativeSessionId);
    setFailure(undefined);
    try { await onOpenChildSession(child); }
    catch (error) { setFailure(errorWords(error, t, 'timeline.child.openFailed')); }
    finally { inFlight.current = false; setOpening(undefined); }
  }
  if (children.length === 0 && !subSessions?.length) return null;
  const { shown, earlier, counts } = splitChildList(childTree(children, childrenFor), node => node.facts, now);
  const summary = [counts.needsYou ? t('timeline.child.needsYou', { count: counts.needsYou }) : '', counts.recent ? t('timeline.child.recent', { count: counts.recent }) : ''].filter(Boolean);
  const tasks = subSessions ? splitChildList(subSessions, subSessionFacts, now) : undefined;
  function renderNode(node: ChildNode): ReactNode {
    const child = node.child;
    const isExpanded = expanded.has(child.nativeSessionId);
    return <li key={child.nativeSessionId} data-child-branch={child.nativeSessionId}>
      <div className="agent-child-branch-row">
        {node.children.length > 0 ? <button type="button" className="agent-child-toggle"
          aria-label={t(isExpanded ? 'timeline.child.collapse' : 'timeline.child.expand', { title: child.title })} aria-expanded={isExpanded}
          onClick={() => setExpanded(current => {
            const next = new Set(current);
            if (next.has(child.nativeSessionId)) next.delete(child.nativeSessionId); else next.add(child.nativeSessionId);
            return next;
          })}>{isExpanded ? '▾' : '▸'}</button> : null}
        <button type="button" className="agent-child-session" data-child-session-id={child.nativeSessionId} data-working={child.status === 'running' || undefined}
          disabled={!onOpenChildSession || opening !== undefined} aria-busy={opening === child.nativeSessionId}
          onClick={() => { void open(child); }}>
          <span className="agent-child-icon" aria-hidden="true">↳</span>
          <span className="agent-child-content">
            <span className="agent-child-title"><span className="agent-session-title" data-session-status={child.status}>{child.title}</span>{child.role ? <small>{child.role}</small> : null}</span>
            {node.children.length > 0 ? <small className="agent-child-descendants" data-working={node.working > (child.status === 'running' ? 1 : 0) || undefined}>{t('timeline.child.descendants', { count: node.total - 1 })}{node.working ? ` · ${t('timeline.child.workingInBranch', { count: node.working })}` : ''}</small> : null}
            {child.description ? <span className="agent-child-description">{child.description}</span> : null}
          </span>
          <span className={`agent-child-status agent-child-status-${child.status ?? 'unknown'}`}>
            {opening === child.nativeSessionId ? t('timeline.opening') : child.status ? t(statusKeys[child.status]) : child.observation === 'saved_history' ? t('timeline.child.savedHistory') : t('timeline.child.statusUnavailable')}
            {child.observation === 'saved_history' && child.status ? <small>{t('timeline.child.savedHistory')}</small> : null}
          </span>
          <span className="agent-child-arrow" aria-hidden="true">→</span>
        </button>
      </div>
      {isExpanded && node.children.length > 0 ? <ul className="agent-child-nested">{node.children.map(renderNode)}</ul> : null}
    </li>;
  }
  /** A row of the delegated-work fold: one line with the name, the state word and the time; it opens the sub-session or the subagent. */
  function renderCompact(row: DelegatedRow): ReactNode {
    const facts = row.facts, time = facts.activityAt === undefined ? undefined : shortTime(facts.activityAt, now, locale);
    const task = row.kind === 'task' ? row.task : undefined, child = row.kind === 'agent' ? row.node.child : undefined;
    const openable = task ? !!onOpenSubSession && (canOpenSubSession?.(task.taskId) ?? true) : !!onOpenChildSession && opening === undefined;
    const tone = task ? taskTone(task, facts) : child!.status ?? 'unknown';
    const word = task ? taskStatusWords(task, facts, now, t) : opening === child!.nativeSessionId ? t('timeline.opening') : child!.status ? t(statusKeys[child!.status]) : t('timeline.child.statusUnavailable');
    return <li key={task ? `task:${task.taskId}` : `agent:${child!.nativeSessionId}`}>
      <Button variant="plain" className="agent-child-session" data-compact="" data-working={facts.state === 'working' || undefined} disabled={!openable}
        {...(task ? { 'data-sub-session-id': task.taskId } : { 'data-child-session-id': child!.nativeSessionId, 'aria-busy': opening === child!.nativeSessionId })}
        onClick={() => { if (task) onOpenSubSession?.(task.taskId); else void open(child!); }}>
        <span className="agent-child-name">{task ? task.title : child!.title}</span>
        <span className={`agent-child-status agent-child-status-${tone}`}>{word}</span>
        {time ? <time className="agent-child-time" dateTime={new Date(facts.activityAt!).toISOString()}>{time}</time> : null}
      </Button></li>;
  }
  const Container = collapsible ? 'details' : 'section';
  const Heading = collapsible ? 'summary' : 'p';
  const failureLine = failure ? <p className="agent-history-error" role="alert">{failure}</p> : null;
  if (tasks) {
    // The fold of a bot session's delegated work stays as small as it can: absent while nothing works or ended in the last half hour, one line (the title and
    // each kind's count) until opened, and at most three one-line rows, sub-sessions before subagents; everything else waits behind "Earlier N".
    const rows: DelegatedRow[] = [...tasks.shown.map(task => ({ kind: 'task' as const, task, facts: subSessionFacts(task) })), ...shown.map(node => ({ kind: 'agent' as const, node, facts: node.facts }))];
    if (!rows.length) return null;
    const top = new Set([...rows].sort((x, y) => RANK[y.facts.state] - RANK[x.facts.state] || (y.facts.activityAt ?? -Infinity) - (x.facts.activityAt ?? -Infinity)).slice(0, DELEGATED_ROWS));
    const rest = [...rows.filter(row => !top.has(row)), ...tasks.earlier.map(task => ({ kind: 'task' as const, task, facts: subSessionFacts(task) })), ...earlier.map(node => ({ kind: 'agent' as const, node, facts: node.facts }))];
    const kinds = [['subSessions', tasks.counts], ['subagents', counts]] as const;
    const parts = (['NeedYou', 'Working', 'Recent'] as const).flatMap(what => kinds.flatMap(([kind, count]) => {
      const value = what === 'NeedYou' ? count.needsYou : what === 'Working' ? count.working : count.recent;
      return value ? [t(`timeline.delegated.${kind}${what}`, { count: value })] : [];
    }));
    const verifying = tasks.counts.verifyingUsage;
    if (verifying) parts.unshift(t('timeline.delegated.verifyingUsage', { count: verifying }));
    const group = (kind: DelegatedRow['kind'], title: string) => {
      const items = rows.filter(row => top.has(row) && row.kind === kind);
      return items.length ? <section className="agent-child-group" aria-label={title} data-group={kind === 'task' ? 'sub-sessions' : 'subagents'}>
        <p className="agent-child-group-title">{title}</p><ul>{items.map(renderCompact)}</ul></section> : null;
    };
    return <Container className="agent-child-sessions" aria-label={label} data-delegated="">
      <Heading className="agent-child-heading" data-compact="" data-verifying={verifying || undefined} data-working={tasks.counts.working + counts.working > 0 || undefined}>{label}
        {parts.length ? <>{' · '}<span className="agent-child-summary" data-delegated-count="">{parts.join(' · ')}</span></> : null}</Heading>
      {group('task', t('timeline.delegated.subSessions'))}
      {group('agent', t('timeline.delegated.subagents'))}
      <EarlierChildren className="agent-child-earlier" items={rest} title={row => row.kind === 'task' ? row.task.title : row.node.child.title} render={items => <ul>{items.map(renderCompact)}</ul>} />
      {failure ? <p className="agent-history-error" role="alert">{failure}</p> : null}
    </Container>;
  }
  return <Container className="agent-child-sessions" aria-label={label}>
    <Heading className="agent-child-heading" data-working={counts.working > 0 || undefined}>{label}{' '}
      {counts.working > 0 ? <span className="agent-child-working-count">{t('timeline.child.working', { count: counts.working })}</span> : null}
      {summary.length ? <span className="agent-child-summary">{summary.join(' · ')}</span> : null}
      {!shown.length ? <span className="agent-child-summary">{t('timeline.child.quiet')}</span> : null}</Heading>
    {shown.length ? <ul>{shown.map(renderNode)}</ul> : null}
    <EarlierChildren className="agent-child-earlier" items={earlier} title={node => node.child.title} render={items => <ul>{items.map(renderNode)}</ul>} />
    {failureLine}
  </Container>;
}

/** The fold shows at most this many rows before "Earlier N". */
const DELEGATED_ROWS = 3;
/** Needs you, then working, then the recently ended by recency: an idle child ranks as ended. */
const RANK = { needs_you: 3, verifying_usage: 2, working: 1, idle: 0, ended: 0 } as const;
type DelegatedRow = { kind: 'task'; task: TaskView; facts: ChildListFacts } | { kind: 'agent'; node: ChildNode; facts: ChildListFacts };
/** A sub-session row's tone and words follow the one rule of `subSessionFacts`; a failed result says so, and an idle one says for how long. */
function taskTone(task: TaskView, facts: ChildListFacts) {
  if (facts.state === 'verifying_usage') return 'verifying';
  return facts.state === 'working' ? 'running' : facts.state === 'needs_you' ? 'waiting' : task.result?.outcome === 'failed' ? 'failed' : 'closed';
}
function taskStatusWords(task: TaskView, facts: ChildListFacts, now: number, t: ReturnType<typeof useTranslate>): string {
  if (facts.state === 'verifying_usage') return t('timeline.child.verifyingUsage');
  if (task.state === 'queued') return t('timeline.delegated.queued');
  if (facts.state === 'working') return t('timeline.child.running');
  if (facts.state === 'needs_you') return t('timeline.child.waiting');
  if (task.result?.outcome === 'failed') return t('timeline.state.failed');
  return facts.state === 'idle' ? t('timeline.delegated.idleFor', { time: idleFor(now - task.updatedAt) }) : t('timeline.child.closed');
}
/** A row's time: the clock time today, otherwise the date. */
function shortTime(at: number, now: number, locale: string): string {
  const date = new Date(at), today = new Date(now), tag = locale === 'zh' ? 'zh-CN' : 'en';
  return date.toDateString() === today.toDateString() ? date.toLocaleTimeString(tag, { hour: 'numeric', minute: '2-digit' }) : date.toLocaleDateString(tag, { month: 'numeric', day: 'numeric' });
}


interface ChildNode { child: AgentChildSessionView; children: ChildNode[]; total: number; working: number; facts: ChildListFacts }
/** A branch reads as its busiest member: it needs you or works when any child in it does, and its activity is its latest. */
function childTree(children: readonly AgentChildSessionView[], childrenFor: AgentChildSessionListProps['childrenFor'], ancestors = new Set<string>()): ChildNode[] {
  const rank = { needs_you: 4, verifying_usage: 3, working: 2, idle: 1, ended: 0 } as const;
  return children.filter(child => !ancestors.has(child.nativeSessionId)).map(child => {
    const nested = childTree(childrenFor?.(child.nativeSessionId) ?? [], childrenFor, new Set([...ancestors, child.nativeSessionId]));
    const own = nativeChildFacts(child);
    const states = [own.state, ...nested.map(node => node.facts.state)];
    const times = [own.activityAt, ...nested.map(node => node.facts.activityAt)].filter((at): at is number => at !== undefined);
    return { child, children: nested, total: 1 + nested.reduce((sum, node) => sum + node.total, 0),
      working: (child.status === 'running' ? 1 : 0) + nested.reduce((sum, node) => sum + node.working, 0),
      facts: { title: child.title, state: states.reduce((best, state) => rank[state] > rank[best] ? state : best),
        ...(times.length ? { activityAt: Math.max(...times) } : {}) } };
  });
}
