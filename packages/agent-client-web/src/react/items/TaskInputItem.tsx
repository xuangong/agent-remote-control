import { createContext, useContext, type ReactNode } from 'react';
import { dayLineLabel, type Locale, type Translate } from '@orchardworks/agent-client';
import { splitItemTag, type TaskInput } from '@orchardworks/agent-remote-protocol';
import { Card } from '../../primitives/Card.js';
import { ActivityGroup } from '../../primitives/Disclosure.js';
import { MarkdownContent } from '../MarkdownContent.js';
import { LocaleContext, useTranslate } from '../locale.js';
import type { MarkdownResourceContext } from '../markdown-resources.js';
import { useTaskDirectory } from '../TaskDirectory.js';

/**
 * Sub-session work and results, which the Relay wrote into a session as input: cards in the conversation, never the person's bubble. A
 * sub-session reads its first work and more work; its bot reads results, what needs the person and what the person wrote to it. Several
 * updates that arrived together are one group of cards.
 */
/** Inside an expanded Activity run its entries show their events plainly: the run is the fold. */
export const ActivityRunContext = createContext(false);
/** Other bots' messages show as marker lines of the bot's conversation (two-party threads): an entry then leaves them out. */
export const ExchangeMarkersShown = createContext(false);

/**
 * The lines an entry's task inputs fold into: standing instructions, routines, the work log, item and chief changes and other assistants'
 * messages (one line per sender). The rest of an entry's inputs (cards, a room's turn, what the person wrote or was asked, and the line that
 * says the Controller restarted, which explains a reply the person saw cut short) stay visible.
 */
export function foldedEventCount(inputs: readonly TaskInput[], exchanges = false): number {
  const senders = new Set<string>();
  let count = 0;
  for (const input of inputs) {
    if (input.kind === 'assistant') { if (!exchanges) senders.add(input.from); }
    else if (input.kind === 'standing' && input.first) continue;
    else if (input.kind === 'standing' || input.kind === 'routine' || input.kind === 'work_log' || input.kind === 'item_changed' || input.kind === 'chief_changed' || input.kind === 'stopped' || input.kind === 'busy') count++;
  }
  return count + senders.size;
}
/** Whether every input of an entry is a bookkeeping event: such an entry can join a run of them. */
export const onlyFoldedEvents = (inputs: readonly TaskInput[], exchanges = false): boolean => inputs.length > 0 && inputs.every(input => (input.kind === 'assistant' && !exchanges) || input.kind === 'standing' || input.kind === 'routine' || input.kind === 'work_log' || input.kind === 'item_changed' || input.kind === 'chief_changed' || input.kind === 'stopped' || input.kind === 'busy');

export function TaskInputItem({ inputs, resourceContext }: { readonly inputs: readonly TaskInput[]; readonly resourceContext?: MarkdownResourceContext }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  const markers = useContext(ExchangeMarkersShown);
  // Other assistants' messages fold into one line per sender, unless marker lines show them; task updates are cards.
  const messages = new Map<string, AssistantInput[]>();
  for (const input of inputs) if (input.kind === 'assistant' && !markers) messages.set(input.from, [...messages.get(input.from) ?? [], input]);
  const rooms = inputs.filter((input): input is RoomInput => input.kind === 'room');
  // The first standing instructions a session is given change nothing the person set: no line (IM audit N26).
  const standing = inputs.filter((input): input is StandingInput => input.kind === 'standing' && !input.first);
  const routines = inputs.filter((input): input is RoutineInput => input.kind === 'routine');
  const wrote = inputs.filter((input): input is PersonWroteInput => input.kind === 'person_wrote');
  const logged = inputs.filter((input): input is WorkLogInput => input.kind === 'work_log');
  const asked = inputs.filter((input): input is AskInput => input.kind === 'ask');
  const changes = inputs.filter((input): input is ItemChangedInput | ChiefChangedInput | StoppedInput => input.kind === 'item_changed' || input.kind === 'chief_changed' || input.kind === 'stopped');
  const restarts = inputs.filter((input): input is RestartedInput => input.kind === 'restarted');
  const busy = inputs.filter((input): input is BusyInput => input.kind === 'busy');
  // Bookkeeping events (standing instructions, routines, the work log, item and chief changes, other assistants' messages) are one line each;
  // two or more in one entry fold into one Activity line. A run of such entries across turns folds in the timeline (ActivityRun) and shows
  // each of them plainly inside it.
  const plain = useContext(ActivityRunContext);
  const events: ReactNode[] = [
    ...standing.map((input, index) => <details key={`standing:${index}`} className="agent-assistant-messages" data-standing-version={input.version}>
      <summary>{t('timeline.standingInstructions')}</summary><MarkdownContent markdown={input.body} resourceContext={resourceContext} /></details>),
    ...[...messages].map(([from, items]) => <AssistantMessages key={from} from={from} items={items} resourceContext={resourceContext} />),
    ...logged.map((input, index) => <details key={`log:${index}`} className="agent-assistant-messages" data-work-log-new={input.count}>
      <summary>{t('timeline.workLog', { count: input.count })}</summary><MarkdownContent markdown={input.body} resourceContext={resourceContext} /></details>),
    ...changes.map((change, index) => <details key={`change:${index}`} className="agent-assistant-messages" data-item-change={change.kind}>
      <summary>{change.kind === 'item_changed' ? t('timeline.itemChanged', { title: change.title }) : change.kind === 'stopped' ? t('timeline.stopped', { by: change.by }) : t('timeline.chiefChanged')}</summary>
      <MarkdownContent markdown={change.kind === 'item_changed' ? change.what : change.body} resourceContext={resourceContext} /></details>),
    ...busy.map((input, index) => <p key={`busy:${index}`} className="agent-assistant-messages" data-busy-turn={input.turnMinutes}>{input.nativeSeconds ? t(input.nativeSeconds === 60 ? 'timeline.nativeRequired' : 'timeline.nativeReminder') : t('timeline.busyMainSession', { turn: input.turnMinutes, step: input.stepMinutes })}</p>),
    ...routines.map((routine, index) => <details key={`routine:${index}`} className="agent-assistant-messages" data-routine={routine.name}>
      <summary>{t(routine.quiet ? 'timeline.routineQuiet' : 'timeline.routineDue', { name: routine.name })}</summary>{routine.body ? <MarkdownContent markdown={routine.body} resourceContext={resourceContext} /> : null}</details>),
  ];
  return <div className="agent-timeline-item agent-task-inputs">
    {inputs.map((input, index) => input.kind === 'assistant' || input.kind === 'room' || input.kind === 'standing' || input.kind === 'routine' || input.kind === 'person_wrote' || input.kind === 'ask' || input.kind === 'work_log' || input.kind === 'item_changed' || input.kind === 'chief_changed' || input.kind === 'stopped' || input.kind === 'busy' || input.kind === 'restarted' ? null : <TaskInputCard key={`${input.taskId}:${index}`} input={input} resourceContext={resourceContext} />)}
    {restarts.map((input, index) => <details key={`restarted:${index}`} className="agent-assistant-messages" data-item-change="restarted">
      <summary>{t('timeline.restarted', { since: localMoment(input.since, locale, t) })}</summary><MarkdownContent markdown={input.body} resourceContext={resourceContext} /></details>)}
    {events.length > 1 && !plain ? <ActivityGroup summary={t('timeline.activity.events', { count: events.length })}>{events.map((event, index) => <li key={index}>{event}</li>)}</ActivityGroup> : events}
    {rooms.map(room => <details key={room.roomId} className="agent-assistant-messages" data-room-id={room.roomId}>
      <summary>{t('timeline.roomTurn', { name: room.name, count: room.count })}</summary><MarkdownContent markdown={room.body} resourceContext={resourceContext} /></details>)}
    {wrote.map((input, index) => <details key={`wrote:${index}`} className="agent-assistant-messages" data-person-wrote={input.bot}>
      <summary>{t('timeline.personWrote', { bot: input.bot })}</summary><MarkdownContent markdown={input.body} resourceContext={resourceContext} /></details>)}
    {asked.map((input, index) => <details key={`ask:${index}`} className="agent-assistant-messages" data-asked-from={input.from}>
      <summary>{t('timeline.personAsks', { from: input.from })}</summary><MarkdownContent markdown={input.body} resourceContext={resourceContext} /></details>)}
  </div>;
}
/** A moment the Relay wrote in UTC (`2026-12-10T11:00Z`), as the person's own clock and calendar say it ("Today 19:00"); text that is no time stays as it is. */
function localMoment(utc: string, locale: Locale, t: Translate): string {
  return Number.isFinite(Date.parse(utc)) ? dayLineLabel(utc, Date.now(), locale, t) : utc;
}
type AssistantInput = Extract<TaskInput, { kind: 'assistant' }>;
type RoomInput = Extract<TaskInput, { kind: 'room' }>;
type StandingInput = Extract<TaskInput, { kind: 'standing' }>;
type RoutineInput = Extract<TaskInput, { kind: 'routine' }>;
type PersonWroteInput = Extract<TaskInput, { kind: 'person_wrote' }>;
type AskInput = Extract<TaskInput, { kind: 'ask' }>;
type WorkLogInput = Extract<TaskInput, { kind: 'work_log' }>;
type ItemChangedInput = Extract<TaskInput, { kind: 'item_changed' }>;
type ChiefChangedInput = Extract<TaskInput, { kind: 'chief_changed' }>;
type StoppedInput = Extract<TaskInput, { kind: 'stopped' }>;
type BusyInput = Extract<TaskInput, { kind: 'busy' }>;
type RestartedInput = Extract<TaskInput, { kind: 'restarted' }>;

/** Messages from another assistant: one quiet line that opens to the messages. */
function AssistantMessages({ from, items, resourceContext }: { readonly from: string; readonly items: readonly AssistantInput[]; readonly resourceContext?: MarkdownResourceContext }) {
  const t = useTranslate();
  const keys = [...new Set(items.flatMap(item => splitItemTag(item.body).item?.key ?? []))];
  return <details className="agent-assistant-messages" data-message-ids={items.map(item => item.messageId).join(' ')}>
    <summary>{t('timeline.assistantMessages', { count: items.length, from })}{keys.length ? ` · ${keys.map(key => t('timeline.itemKey', { key })).join(', ')}` : ''}</summary>
    {items.map(item => <TaggedBody key={item.messageId} body={item.body} resourceContext={resourceContext} />)}
  </details>;
}

function TaskInputCard({ input, resourceContext }: { readonly input: Exclude<TaskInput, AssistantInput | RoomInput | StandingInput | RoutineInput | PersonWroteInput | AskInput | WorkLogInput | ItemChangedInput | ChiefChangedInput | StoppedInput | BusyInput | RestartedInput>; readonly resourceContext?: MarkdownResourceContext }) {
  const t = useTranslate();
  const directory = useTaskDirectory();
  const kicker = input.kind === 'brief' ? t('timeline.sub.brief', { from: input.from }) : input.kind === 'message' ? t('timeline.sub.message', { from: input.from })
    : t(`timeline.sub.${input.kind === 'needs_you' ? 'needsYou' : input.kind}`);
  const title = input.kind === 'message' ? undefined : input.title;
  const { item, body } = splitItemTag(input.kind === 'brief' ? input.brief : input.body);
  return <article className="agent-task-input" data-task-kind={input.kind} data-task-id={input.taskId} aria-label={title ? t('timeline.sub.label', { title }) : kicker}>
    <Card tone="tint" className="agent-task-card">
      <header className="agent-task-header">
        <span className="agent-task-kicker">{kicker}</span>
        {title ? <span className="agent-task-title">{title}</span> : null}
        {item ? <span className="agent-task-item" data-item-key={item.key}>{t('timeline.itemTag', { key: item.key, title: item.title })}</span> : null}
        {toOwner(input.kind) && directory?.canOpen(input.taskId) ? <button type="button" className="agent-task-open" onClick={() => directory.open(input.taskId)}>{t('timeline.sub.open')}</button> : null}
      </header>
      <MarkdownContent markdown={body} resourceContext={resourceContext} />
    </Card>
  </article>;
}

/** Work reaches the sub-session, whose conversation is already on screen; the rest reaches its bot, whose card opens the sub-session. */
const toOwner = (kind: TaskInput['kind']) => kind !== 'brief' && kind !== 'message';

/** A message body whose first line may name the board item it serves: the line shows as a quiet note above the text, never as part of it. */
function TaggedBody({ body, resourceContext }: { readonly body: string; readonly resourceContext?: MarkdownResourceContext }) {
  const t = useTranslate();
  const { item, body: text } = splitItemTag(body);
  return <>{item ? <p className="agent-task-item" data-item-key={item.key}>{t('timeline.itemTag', { key: item.key, title: item.title })}</p> : null}<MarkdownContent markdown={text} resourceContext={resourceContext} /></>;
}
