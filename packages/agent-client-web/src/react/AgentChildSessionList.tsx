import { errorWords, splitChildList, type ChildListFacts } from '@orchardworks/agent-client';
import { useRef, useState, type ReactNode } from 'react';
import type { AgentChildSession } from '@orchardworks/agent-remote-protocol';
import { useTranslate } from './locale.js';
import { EarlierChildren } from './EarlierChildren.js';

export type AgentChildSessionView = Pick<AgentChildSession, 'nativeSessionId' | 'title'> & Partial<AgentChildSession>;

export interface AgentChildSessionListProps {
  readonly children: readonly AgentChildSessionView[];
  readonly childrenFor?: (nativeSessionId: string) => readonly AgentChildSessionView[];
  readonly label?: string;
  readonly collapsible?: boolean;
  readonly onOpenChildSession?: (child: AgentChildSessionView) => void | Promise<void>;
  /** The time the list judges "recent" against; the page's clock by default. */
  readonly now?: number;
}

const statusKeys = {
  starting: 'timeline.child.starting', idle: 'timeline.child.idle', running: 'timeline.child.running', waiting: 'timeline.child.waiting', failed: 'timeline.state.failed', closed: 'timeline.child.closed',
} as const satisfies Record<AgentChildSession['status'], string>;

/**
 * A conversation's subagents: by default those that need the person, work or ended within the last half hour, the most recent
 * activity first; the heading names what those do. Older ended ones wait behind "Earlier N", searchable by title.
 */
export function AgentChildSessionList({ children, childrenFor, label: labelProp, collapsible = false, onOpenChildSession, now = Date.now() }: AgentChildSessionListProps) {
  const t = useTranslate();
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
  if (children.length === 0) return null;
  const { shown, earlier, counts } = splitChildList(childTree(children, childrenFor), node => node.facts, now);
  const summary = [counts.needsYou ? t('timeline.child.needsYou', { count: counts.needsYou }) : '', counts.recent ? t('timeline.child.recent', { count: counts.recent }) : ''].filter(Boolean);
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
  const Container = collapsible ? 'details' : 'section';
  const Heading = collapsible ? 'summary' : 'p';
  return <Container className="agent-child-sessions" aria-label={label}>
    <Heading className="agent-child-heading" data-working={counts.working > 0 || undefined}>{label}{' '}
      {counts.working > 0 ? <span className="agent-child-working-count">{t('timeline.child.working', { count: counts.working })}</span> : null}
      {summary.length ? <span className="agent-child-summary">{summary.join(' · ')}</span> : null}
      {!shown.length ? <span className="agent-child-summary">{t('timeline.child.quiet')}</span> : null}</Heading>
    {shown.length ? <ul>{shown.map(renderNode)}</ul> : null}
    <EarlierChildren className="agent-child-earlier" items={earlier} title={node => node.child.title} render={items => <ul>{items.map(renderNode)}</ul>} />
    {failure ? <p className="agent-history-error" role="alert">{failure}</p> : null}
  </Container>;
}

interface ChildNode { child: AgentChildSessionView; children: ChildNode[]; total: number; working: number; facts: ChildListFacts }
const childState = (status: AgentChildSessionView['status']): ChildListFacts['state'] => status === 'waiting' ? 'needs_you'
  : status === 'running' || status === 'starting' ? 'working' : status === 'idle' ? 'idle' : 'ended';
const activityOf = (child: AgentChildSessionView): number | undefined => {
  const at = Date.parse(child.updatedAt ?? child.createdAt ?? '');
  return Number.isFinite(at) ? at : undefined;
};
/** A branch reads as its busiest member: it needs you or works when any child in it does, and its activity is its latest. */
function childTree(children: readonly AgentChildSessionView[], childrenFor: AgentChildSessionListProps['childrenFor'], ancestors = new Set<string>()): ChildNode[] {
  const rank = { needs_you: 3, working: 2, idle: 1, ended: 0 } as const;
  return children.filter(child => !ancestors.has(child.nativeSessionId)).map(child => {
    const nested = childTree(childrenFor?.(child.nativeSessionId) ?? [], childrenFor, new Set([...ancestors, child.nativeSessionId]));
    const states = [childState(child.status), ...nested.map(node => node.facts.state)];
    const times = [activityOf(child), ...nested.map(node => node.facts.activityAt)].filter((at): at is number => at !== undefined);
    return { child, children: nested, total: 1 + nested.reduce((sum, node) => sum + node.total, 0),
      working: (child.status === 'running' ? 1 : 0) + nested.reduce((sum, node) => sum + node.working, 0),
      facts: { title: child.title, state: states.reduce((best, state) => rank[state] > rank[best] ? state : best),
        ...(times.length ? { activityAt: Math.max(...times) } : {}) } };
  });
}
