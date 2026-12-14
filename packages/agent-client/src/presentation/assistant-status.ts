/**
 * What an assistant is doing, in one sentence (I3 plan, section 4.3). One pure rule over the facts a list row, the top bar and
 * the details panel already hold; the first matching state wins:
 * needs you, host uninstalled, host offline, failed, ended, resting, working, background, waiting to send, idle, unknown.
 * `background`: its turn ended while work its CLI started beside the turn still runs; it is never idle or done until that work ends (conversation-column V28).
 *
 * - Never speaks of connections: an unknown or offline activity alone is `unknown` or `host_offline`, never "working".
 * - Control notices (terminal in control, other controller, read only, agent unavailable) are the composer's words and do not
 *   change the state.
 */
import type { AgentStatus } from '@orchardworks/agent-remote-protocol';
import type { SessionNotice } from '../client/session-presentation.js';
import { translator, type Translate } from './messages.js';
import { hostCondition } from './host-condition.js';

export interface AssistantFacts {
  /** The session's activity; a superset of the shared session states. */
  readonly activity: AgentStatus | 'background' | 'unknown' | 'offline';
  readonly host?: { readonly online: boolean; readonly reconnecting?: true; readonly name?: string; readonly uninstalled?: true; readonly uninstalledAt?: number };
  readonly asleep: boolean;
  /** An outbox entry waits for the session. */
  readonly waitingToSend: boolean;
  /** The session's business notice, when its replica is open. */
  readonly notice?: SessionNotice;
  readonly replyPreview?: string;
  /** The reply is one the reader has not seen (a list row's unread dot): the row says it, while the assistant still works too. */
  readonly replyUnread?: boolean;
}

export type AssistantState = 'needs_you' | 'working' | 'background' | 'waiting_to_send' | 'failed' | 'ended' | 'host_uninstalled' | 'host_reconnecting' | 'host_offline' | 'resting' | 'idle' | 'unknown';
/** The avatar's moods; the same words the web client's avatar takes. */
export type AssistantMood = 'idle' | 'working' | 'needs_you' | 'resting';
export interface AssistantStatus { readonly state: AssistantState; readonly sentence: string; readonly mood: AssistantMood }

const MOODS: Readonly<Record<AssistantState, AssistantMood>> = {
  needs_you: 'needs_you', working: 'working', background: 'working', resting: 'resting',
  waiting_to_send: 'idle', failed: 'idle', ended: 'idle', host_uninstalled: 'idle', host_reconnecting: 'idle', host_offline: 'idle', idle: 'idle', unknown: 'idle',
};

const preview = (text: string | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();

function stateOf(facts: AssistantFacts): AssistantState {
  const { activity, notice } = facts;
  if (activity === 'waiting') return 'needs_you';
  if (notice?.kind === 'host_uninstalled' || facts.host && hostCondition(facts.host).state === 'uninstalled') return 'host_uninstalled';
  if (notice?.kind === 'host_reconnecting' || facts.host?.online === false && facts.host.reconnecting === true) return 'host_reconnecting';
  if (notice?.kind === 'host_offline' || facts.host?.online === false || activity === 'offline') return 'host_offline';
  if (activity === 'failed' || notice?.kind === 'failed' || notice?.kind === 'unavailable') return 'failed';
  if (activity === 'closed' || notice?.kind === 'ended') return 'ended';
  if (facts.asleep) return 'resting';
  if (activity === 'running' || activity === 'starting') return 'working';
  if (activity === 'background') return 'background';
  if (facts.waitingToSend) return 'waiting_to_send';
  return activity === 'idle' ? 'idle' : 'unknown';
}

function sentenceOf(state: AssistantState, facts: AssistantFacts, t: Translate): string {
  switch (state) {
    case 'needs_you': return t('assistant.needsYou');
    case 'host_uninstalled': {
      const host = facts.notice?.kind === 'host_uninstalled' && facts.notice.hostName || facts.host?.name;
      return host ? t('assistant.hostUninstalled', { host }) : t('assistant.hostUninstalledUnnamed');
    }
    case 'host_reconnecting': {
      const host = facts.notice?.kind === 'host_reconnecting' && facts.notice.hostName || facts.host?.name;
      return host ? t('assistant.hostReconnecting', { host }) : t('assistant.hostReconnectingUnnamed');
    }
    case 'host_offline': {
      const host = facts.notice?.kind === 'host_offline' && facts.notice.hostName || facts.host?.name;
      return host ? t('assistant.hostOffline', { host }) : t('assistant.hostOfflineUnnamed');
    }
    case 'failed': return t('assistant.failed');
    case 'ended': return t('assistant.ended');
    case 'resting': return t('assistant.resting');
    case 'working': return facts.replyUnread && preview(facts.replyPreview) || t('assistant.working');
    case 'background': return t('assistant.background');
    case 'waiting_to_send': return t('assistant.waitingToSend');
    case 'idle': return preview(facts.replyPreview) || t('assistant.ready');
    case 'unknown': return preview(facts.replyPreview);
  }
}

export function assistantStatus(facts: AssistantFacts, t: Translate = translator('en')): AssistantStatus {
  const state = stateOf(facts);
  return { state, sentence: sentenceOf(state, facts, t), mood: MOODS[state] };
}

/**
 * A state in one or two words, for lists that roll several assistants up (a Window and its views in Window mode's list,
 * the panes of the Window overview); the assistant view says the sentence. Quiet states have no word.
 */
export function assistantStateWord(state: AssistantState, t: Translate = translator('en')): string | undefined {
  switch (state) {
    case 'needs_you': return t('state.needsYou');
    case 'working': return t('state.working');
    case 'background': return t('state.background');
    case 'failed': return t('state.failed');
    case 'host_uninstalled': return t('state.hostUninstalled');
    case 'host_reconnecting': return t('state.hostReconnecting');
    case 'host_offline': return t('state.hostOffline');
    default: return undefined;
  }
}
