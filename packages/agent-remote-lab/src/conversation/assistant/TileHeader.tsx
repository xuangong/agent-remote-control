import { useId, type ReactNode } from 'react';
import { assistantStateWord, assistantStatus, sessionGoalView, type AssistantFacts, type AssistantState } from '@orchardworks/agent-client';
import type { AgentSessionGoal } from '@orchardworks/agent-remote-protocol';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { Badge, type BadgeTone } from '@orchardworks/agent-client-web/primitives';
import { SessionHeading } from '../SessionHeading.js';
import { useSharedFeed } from '../../kernel/shared-feeds.js';

/** A session as the shared feeds know it, for its latest reply. */
export interface TileSession { readonly hostId: string; readonly providerId: string; readonly nativeSessionId: string }

const STATE_TONE: Partial<Record<AssistantState, BadgeTone>> = { needs_you: 'warning', working: 'brand', failed: 'danger', host_offline: 'danger' };
const GOAL_TONE: Partial<Record<AgentSessionGoal['status'], BadgeTone>> = { active: 'brand', complete: 'success', blocked: 'danger', usage_limited: 'danger', budget_limited: 'danger' };
/** States that ask for the person's eye; a goal's badge gives way to them, and says its own words otherwise. */
const URGENT: readonly AssistantState[] = ['needs_you', 'working', 'background', 'failed', 'host_offline'];

/**
 * A Window tile's header: the assistant's avatar and name, which open its details as Bot mode's title does; one status chip that says
 * what it is doing in a word (its goal, while nothing more urgent is going on); and one ⋯ menu with the tile's controls. The session's
 * title (renamed and dragged as before) is a line of its own under them. The chip's tooltip says the latest reply as Bot mode's row
 * does; it follows the shared feeds itself, so their frames render this header and not the conversation.
 */
export function TileHeader({ name, avatar, title, facts, session, goal, ended = false, detailsOpen, detailsId, onToggleDetails, menu }: {
  name: string; avatar?: ReactNode; title?: ReactNode; facts: Omit<AssistantFacts, 'replyPreview'>; session?: TileSession;
  /** The session's completion goal: the chip says it, and the pinned line in the conversation has the rest. */
  goal?: AgentSessionGoal;
  /** The conversation has ended, whatever its session still reports. */
  ended?: boolean;
  detailsOpen: boolean; detailsId: string; onToggleDetails(): void; menu?: ReactNode;
}) {
  const t = useTranslate();
  const sentenceId = useId();
  const reply = useSharedFeed(snapshot => session ? snapshot.states?.reply(session)?.preview : undefined);
  const goalView = goal ? sessionGoalView(goal, t) : undefined;
  const status = assistantStatus({ ...facts, ...(reply ? { replyPreview: reply } : {}) }, t);
  const state: AssistantState = ended ? 'ended' : status.state;
  const word = state === 'ended' ? t('state.ended') : assistantStateWord(state, t) ?? t('state.idle');
  const sentence = ended ? t('assistant.ended') : status.sentence;
  const showGoal = goalView && !ended && !URGENT.includes(state);
  return <SessionHeading className="lab-tile-heading" trailing={menu}>
    <span className="lab-tile-identity">
      <span className="lab-tile-line">
        <button type="button" className="lab-tile-who" aria-label={t('details.open', { name })} aria-expanded={detailsOpen} aria-controls={detailsId}
          aria-describedby={sentence ? sentenceId : undefined} onClick={onToggleDetails}>
          {avatar ? <span className="lab-tile-avatar">{avatar}</span> : null}<span className="lab-tile-name">{name}</span>
        </button>
        {showGoal ? <span className="lab-tile-chip" data-goal-badge="" data-goal-status={goalView.status} title={goalView.detail}>
          <Badge tone={GOAL_TONE[goal!.status] ?? 'neutral'} label={goalView.badge} /></span>
          : <span id={sentenceId} className="lab-tile-chip" data-state={state} title={sentence || undefined}>
            <Badge tone={STATE_TONE[state] ?? 'neutral'} label={word} /></span>}
      </span>
      {title ? <span className="lab-tile-subtitle">{title}</span> : null}
    </span>
  </SessionHeading>;
}
