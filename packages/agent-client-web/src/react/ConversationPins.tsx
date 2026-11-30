import type { AgentReplicaState } from '@orchardworks/agent-client';
import { PageCards } from './items/PageCards.js';
import { SessionGoalLine } from './items/SessionGoalLine.js';
import { useTaskDirectory } from './TaskDirectory.js';

/**
 * What stays above a conversation: the goal its session works toward and the team page of its bot, each a banner in the column's flow.
 * The host places it between the conversation's header and its scrolling timeline, so the timeline scrolls below it and nothing is
 * covered. `onGoalAction` runs a command of the session on the goal (Pause, Resume, Clear goal); absent, the goal only reads.
 */
export function ConversationPins({ state, onGoalAction }: { readonly state: Pick<AgentReplicaState, 'agent'>; readonly onGoalAction?: (commandId: string, args: string) => Promise<unknown> }) {
  const directory = useTaskDirectory();
  const agent = state.agent;
  const pages = agent?.runtimeInfo.sessionId && agent.providerId ? directory?.pages?.({ providerId: agent.providerId, nativeSessionId: agent.runtimeInfo.sessionId }) ?? [] : [];
  const goal = agent?.runtimeInfo.goal;
  if (!goal && !pages.length) return null;
  return <div className="agent-pins" data-pinned-lines="">
    {goal ? <SessionGoalLine goal={goal} {...(onGoalAction ? { onAction: onGoalAction } : {})} /> : null}
    <PageCards pages={pages} />
  </div>;
}
