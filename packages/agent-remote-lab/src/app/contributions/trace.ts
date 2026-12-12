// What a view says about its Trace: opening an entry in the Trace, and revealing the entry the Trace, a letter or a message search asked for.
import type { SessionViewContribution, SessionViewContext } from '../../conversation/session-view-contribution.js';
import type { PresentationScope } from './scope.js';
import { sessionKey } from '../../kernel/session-tree.js';
import type { TraceEntryRequest } from '../../kernel/trace-model.js';

const newer = (left?: TraceEntryRequest, right?: TraceEntryRequest) => (!left || right && right.requestId > left.requestId ? right : left);

export type TraceContributionInputs = Pick<PresentationScope, 'letterReveals' | 'messageReveal' | 'setTraceNavigation' | 'showView' | 'state' | 'traceRequest' | 'traceRequestCounter' | 'windowWorkspace'>;

export const traceContribution = ({ letterReveals, messageReveal, setTraceNavigation, showView, state, traceRequest, traceRequestCounter, windowWorkspace }: TraceContributionInputs) => ({ context, source, view, botPresentation }: SessionViewContext): SessionViewContribution => ({
  props: {
    onInspectEntry: botPresentation ? undefined : (key: string) => {
      if (view) windowWorkspace.authority?.operate({ type: 'view.select', viewId: view.id });
      setTraceNavigation({ scope: JSON.stringify([context.state?.agent?.id, context.state?.timeline.epoch]), key, view: 'trace', requestId: ++traceRequestCounter.current });
      showView('trace');
    },
    // A message chosen in search shows in its chat in either presentation; of it and a letter's, the newer request wins.
    revealEntry: newer(messageReveal?.session === sessionKey(source) ? messageReveal.request : undefined, botPresentation ? undefined
      : letterReveals[source.agentId] ?? (traceRequest?.view === 'workbench' && context.state?.agent?.id === state?.agent?.id ? traceRequest : undefined)),
  },
});
