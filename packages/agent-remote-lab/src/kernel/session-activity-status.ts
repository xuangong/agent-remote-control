import type { AgentStatus } from '@orchardworks/agent-remote-protocol';
import { storedWords, translator, type SessionStateRef, type SessionStatesView, type Translate } from '@orchardworks/agent-client';
import { sessionKey } from './session-tree.js';
import type { SessionObservation } from './tracking-state.js';

/**
 * offline: the session's Host is not connected. unknown: no live or recently confirmed state. background: its turn ended while background work its CLI
 * started still runs (conversation-column V28); it is neither working nor idle.
 */
export type SessionActivityStatus = AgentStatus | 'background' | 'unknown' | 'offline';

/** The status groups Track counts and filters by, in the order it shows them; a session's own state is worded by assistantStatus. */
export const activityGroups: readonly { status: SessionActivityStatus; label: string; activities: readonly SessionActivityStatus[] }[] = [
  { status: 'running', label: 'Working', activities: ['running'] },
  { status: 'background', label: 'In the background', activities: ['background'] },
  { status: 'waiting', label: 'Pending', activities: ['waiting', 'starting'] },
  { status: 'idle', label: 'Idle', activities: ['idle'] },
  { status: 'failed', label: 'Failed', activities: ['failed'] },
  { status: 'closed', label: 'Closed', activities: ['closed'] },
  { status: 'unknown', label: 'Status unavailable', activities: ['unknown'] },
  { status: 'offline', label: 'Host offline', activities: ['offline'] },
];


/** A status group's label in the locale's words. */
export function activityGroupLabel(group: { readonly label: string }, t: Translate = translator('en')): string {
  return storedWords(group.label, t);
}

/**
 * A session's activity as every surface of the page shows it: the live conversation this page shows of it (the states' `shown` reading), then Track's
 * live observation, then the state the Relay shares. A shown conversation's header and body both read it, so they never disagree (conversation-column V27).
 * `shown: false` leaves the shown conversation out, for a reader that only needs to hear of a change some time (a window title's trigger).
 */
export function sessionActivity(session: SessionStateRef, observations?: Readonly<Record<string, SessionObservation>>, states?: SessionStatesView, { shown = true }: { shown?: boolean } = {}): SessionActivityStatus {
  const reported = states?.state(session).state;
  // A Host the Relay says is away outranks a conversation that has not noticed yet.
  const live = shown && reported !== 'offline' ? states?.shown?.(session) : undefined;
  if (live) return live;
  const observed = observations?.[sessionKey(session)];
  if (observed?.connection === 'ready' && observed.activity) return observed.activity;
  return reported ?? 'unknown';
}

/**
 * What a group of sessions most needs: waiting for the owner, then failed, then working (a starting session works), then work running in the background,
 * then idle. Nothing when none is known.
 */
export function windowActivity(statuses: readonly SessionActivityStatus[]): 'waiting' | 'failed' | 'running' | 'background' | 'idle' | undefined {
  if (statuses.includes('waiting')) return 'waiting';
  if (statuses.includes('failed')) return 'failed';
  if (statuses.some(status => status === 'running' || status === 'starting')) return 'running';
  if (statuses.includes('background')) return 'background';
  return statuses.includes('idle') ? 'idle' : undefined;
}
