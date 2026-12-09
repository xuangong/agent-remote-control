import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { WINDOW_VIEW_LIMIT, WindowEdit, WorkspaceWindow, decodeWorkspaceWindow, isWorkspaceWindow, type WindowSessionBinding, type WindowView } from './window-workspace.js';
import { WindowLayoutError, applyWindowOperation } from './window-workspace-operations.js';
import { BotGuidance, BotId, BotLabel, BotMemory, BotMission, BotName, BotPersonality, BotPicture } from './bots.js';
export { BotPicture, readBotPicture } from './bots.js';

const strict = { additionalProperties: false } as const;
const id = Type.String({ minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9_.:-]+$' });
const counter = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
/** A fractional index: ranks compare as strings and never end in 0, so a new one fits between any two others until the length limit. */
const rank = Type.String({ minLength: 1, maxLength: 64, pattern: '^[0-9a-z]*[1-9a-z]$' });

/** What Bot mode shows for one bot beyond its session's title. */
export const WindowBotDetails = Type.Object({
  /**
   * The assistant's own name, which the owner gives it. Absent, every client calls it by the same generated name (the
   * `assistantNames` rule of `@orchardworks/agent-client`) and stores that name with the bot's first edit. A session's title
   * is never the name.
   */
  name: Type.Optional(BotName),
  label: Type.Optional(BotLabel),
  picture: Type.Optional(BotPicture),
  /**
   * How much of a turn the assistant view shows for this bot. Absent follows the device's default. All three modes are accepted, `concise` included,
   * so a bot can be set to Concise on a device whose default is Process or Full; any other value is refused.
   */
  process: Type.Optional(Type.Union([Type.Literal('concise'), Type.Literal('process'), Type.Literal('full')])),
  pinned: Type.Optional(Type.Literal(true)),
  hidden: Type.Optional(Type.Literal(true)),
  /** Asleep: quiet on every device, its conversation released until someone opens it, which wakes it. */
  asleep: Type.Optional(Type.Literal(true)),
  /** Muted: its chat sends no reminders and its unread replies show a quiet dot, on every device. */
  muted: Type.Optional(Type.Literal(true)),
  rank: Type.Optional(rank),
  /** The bot's record at the Relay. Responses carry it; a change that leaves it out keeps the bot of the same view. */
  botId: Type.Optional(BotId),
  /** What the bot is for, in its record; its standing instructions after the base instructions. */
  mission: Type.Optional(BotMission),
  /** How it works, in its record: a short standing note beside the mission that its chief or the bot itself keeps (operating model 2.7). */
  guidance: Type.Optional(BotGuidance),
  /** One line the person sets, in its record: it refines the account's Style for this bot. Only the person writes it. */
  personality: Type.Optional(BotPersonality),
  /** What the bot learned, in its record: its facts, which its sessions start with. The bot's own sessions and the person write it. */
  memory: Type.Optional(BotMemory),
  /** Its chief: the bot that created it, in its record; absent, the person. Responses carry it; a change cannot set it. */
  chief: Type.Optional(BotId),
  /** The person's primary bot, in its record. Responses carry it; a change cannot set it. */
  primary: Type.Optional(Type.Literal(true)),
}, strict);
export type WindowBotDetails = Static<typeof WindowBotDetails>;
/**
 * Which reminders a group's assistants send: both (needs you and finished), or only needs you. Absent is both; both values are
 * accepted so a later choice can be added beside them.
 */
export const WindowGroupNotifications = Type.Union([Type.Literal('all'), Type.Literal('needs_you')]);
export type WindowGroupNotifications = Static<typeof WindowGroupNotifications>;
/** A group's section in Bot mode. Bots without details use their defaults. `muted` and `notifications` are the group's own settings. */
export const WindowBots = Type.Object({
  rank,
  members: Type.Record(Type.String({ pattern: '^[A-Za-z0-9_.:-]{1,128}$' }), WindowBotDetails, { maxProperties: WINDOW_VIEW_LIMIT, additionalProperties: false }),
  muted: Type.Optional(Type.Literal(true)),
  notifications: Type.Optional(WindowGroupNotifications),
}, strict);
export type WindowBots = Static<typeof WindowBots>;
/** The reminders an assistant can send: it needs you (`waiting`), and it finished a turn (`idle`). */
export type AssistantReminder = 'waiting' | 'idle';
/**
 * The reminders an assistant sends, on every device and from the Relay: none while it or its group is muted, only "needs you" when its
 * group asks for that, otherwise both. A device's own switch comes before this.
 */
export function assistantReminders(group: Pick<WindowGroup, 'bots'> | undefined, details: WindowBotDetails | undefined): readonly AssistantReminder[] {
  if (details?.muted || group?.bots?.muted) return [];
  return group?.bots?.notifications === 'needs_you' ? ['waiting'] : ['waiting', 'idle'];
}
/** Present only for a group hidden in a mode: `window: false` hides it in Window mode, `bots: false` in Bot mode. */
export const WindowPresentation = Type.Object({ window: Type.Optional(Type.Literal(false)), bots: Type.Optional(Type.Literal(false)) }, { ...strict, minProperties: 1 });
export type WindowPresentation = Static<typeof WindowPresentation>;
/** One grouping of sessions: a Window document and the appearances it is managed in. */
export const WindowGroup = Type.Object({ window: WorkspaceWindow, bots: Type.Optional(WindowBots), presentation: Type.Optional(WindowPresentation) }, strict);
export type WindowGroup = Static<typeof WindowGroup>;

const GroupEdit = Type.Union([
  Type.Object({ type: Type.Literal('bots.add'), rank }, strict),
  Type.Object({ type: Type.Literal('bots.remove') }, strict),
  Type.Object({ type: Type.Literal('window.add') }, strict),
  Type.Object({ type: Type.Literal('window.remove') }, strict),
  /** Hides the group in Bot mode, or shows it there again; the Window and the bot details are unchanged. */
  Type.Object({ type: Type.Literal('bots.hide') }, strict),
  Type.Object({ type: Type.Literal('bots.show') }, strict),
  /** Replaces the bot's details. */
  Type.Object({ type: Type.Literal('bot.update'), viewId: id, details: WindowBotDetails }, strict),
  Type.Object({ type: Type.Literal('section.rank'), rank }, strict),
  /** Replaces the group's own settings: muted, and which reminders its assistants send. Absent fields are cleared. */
  Type.Object({ type: Type.Literal('section.settings'), muted: Type.Optional(Type.Literal(true)), notifications: Type.Optional(WindowGroupNotifications) }, strict),
]);
export const WindowGroupEdit = Type.Union([...WindowEdit.anyOf, ...GroupEdit.anyOf]);
export type WindowGroupEdit = Static<typeof WindowGroupEdit>;
export const WindowGroupOperation = Type.Union([WindowGroupEdit,
  Type.Object({ type: Type.Literal('batch'), operations: Type.Array(WindowGroupEdit, { minItems: 1, maxItems: 128 }) }, strict)]);
export type WindowGroupOperation = Static<typeof WindowGroupOperation>;
export const WindowGroupMutation = Type.Object({ operationId: id, issuedAt: counter, baseRevision: counter, operation: WindowGroupOperation }, strict);
export type WindowGroupMutation = Static<typeof WindowGroupMutation>;
export const WindowGroupCreateRequest = Type.Object({ operationId: id, issuedAt: counter, window: WorkspaceWindow,
  bots: Type.Optional(WindowBots), presentation: Type.Optional(WindowPresentation) }, strict);
export type WindowGroupCreateRequest = Static<typeof WindowGroupCreateRequest>;
/** Sent to the target group: the source group's views join it and the source is deleted. */
export const WindowMergeRequest = Type.Object({ operationId: id, issuedAt: counter, baseRevision: counter, source: id, sourceRevision: counter }, strict);
export type WindowMergeRequest = Static<typeof WindowMergeRequest>;
/** Sent to a group that is both a Window and a section: the section moves to a new group. */
export const WindowSplitRequest = Type.Object({ operationId: id, issuedAt: counter, baseRevision: counter, newId: id }, strict);
export type WindowSplitRequest = Static<typeof WindowSplitRequest>;
/** Sent to the source group: one bot, its attached views and its details move to the target section. */
export const WindowTransferRequest = Type.Object({ operationId: id, issuedAt: counter, baseRevision: counter, viewId: id, target: id, targetRevision: counter }, strict);
export type WindowTransferRequest = Static<typeof WindowTransferRequest>;

/** A refusal by a group rule; its code reaches clients unlike other layout errors. */
export class WindowGroupError extends WindowLayoutError {
  constructor(code: string, message: string) { super(code, message); this.name = 'WindowGroupError'; }
}

/**
 * A bot is a view showing a current session: ordinary sessions, Sides (attached views) and sessions a feature manages.
 * Asks, history views, subagents' views and empty views are not bots; an Ask nests under its bot.
 */
export function isBotView(view: WindowView): view is WindowView & { binding: WindowSessionBinding } {
  return view.binding !== undefined && view.binding.sessionIntent === undefined
    && view.binding.parentNativeSessionId === undefined && view.binding.subSessionOf === undefined && view.feature?.kind !== 'ask';
}
type WorkSessionBinding = WindowSessionBinding & { subSessionOf: NonNullable<WindowSessionBinding['subSessionOf']> };
/**
 * A work session view: a view showing a sub-session, the working session a bot started with `create_sub_session`. Only its bot and
 * the person direct it. It is never a bot, so it is not counted, listed or messaged as one, and it belongs to its bot's view.
 */
export function isWorkSessionView(view: WindowView): view is WindowView & { binding: WorkSessionBinding } {
  return view.binding?.subSessionOf !== undefined && view.binding.sessionIntent === undefined && view.feature?.kind !== 'ask';
}
/** The work session views of one bot view: those of the bot's session, attached to it or beside it in the group. */
export function workSessionViewsOf(group: Pick<WindowGroup, 'window'>, botView: Pick<WindowView, 'id' | 'binding'>): Array<WindowView & { binding: WorkSessionBinding }> {
  return group.window.views.filter(isWorkSessionView).filter(view => view.attachedTo === botView.id
    || (!!botView.binding && windowSessionIdentity(view.binding.subSessionOf) === windowSessionIdentity(botView.binding)));
}
/**
 * A subagent view: a view showing a session that another session spawned (a native in-turn child). It is never a bot, so it is
 * not counted, listed or messaged as one; it belongs to the view of its parent session in the same group.
 */
export function isSubagentView(view: WindowView): view is WindowView & { binding: WindowSessionBinding & { parentNativeSessionId: string } } {
  return view.binding?.parentNativeSessionId !== undefined && view.binding.sessionIntent === undefined && view.feature?.kind !== 'ask';
}
/** The subagent views of one bot view: those showing a child of the bot's session, attached to it or beside it in the group. */
export function subagentViewsOf(group: Pick<WindowGroup, 'window'>, botView: Pick<WindowView, 'id' | 'binding'>): Array<WindowView & { binding: WindowSessionBinding & { parentNativeSessionId: string } }> {
  return group.window.views.filter(isSubagentView).filter(view => view.attachedTo === botView.id
    || (!!botView.binding && view.binding.parentNativeSessionId === botView.binding.nativeSessionId && view.binding.hostId === botView.binding.hostId && view.binding.providerId === botView.binding.providerId));
}
/**
 * The group as the Relay knows it: a view whose session the Relay has recorded as a child of another session (a native subagent)
 * carries that parent, and one it has recorded as a sub-session of a bot carries that bot's session, whatever the client that wrote
 * it said, so it is never a bot. Returns the same group when no view changes.
 */
export function withKnownParents(group: WindowGroup, parentOf: (binding: WindowSessionBinding) => string | undefined,
  workParentOf: (binding: WindowSessionBinding) => NonNullable<WindowSessionBinding['subSessionOf']> | undefined = () => undefined): WindowGroup {
  let changed = false;
  const views = group.window.views.map(view => {
    const binding = view.binding;
    if (!binding || binding.parentNativeSessionId !== undefined || binding.subSessionOf !== undefined || binding.sessionIntent !== undefined) return view;
    const parent = parentOf(binding);
    if (parent !== undefined && parent !== binding.nativeSessionId) { changed = true; return { ...view, binding: { ...binding, parentNativeSessionId: parent } }; }
    const owner = workParentOf(binding);
    if (owner === undefined || windowSessionIdentity(owner) === windowSessionIdentity(binding)) return view;
    changed = true;
    return { ...view, binding: { ...binding, subSessionOf: owner } };
  });
  return changed ? pruneBotDetails({ ...group, window: { ...group.window, views } }) : group;
}
/**
 * Whether binding the view to this session would take a bot's conversation away, which a group with bot details refuses
 * (rule 1: a bot keeps its conversation). The bot's own session may change its title or role details; another session,
 * or a history or subagent view of any session, opens beside the bot instead. Clients ask before binding, as the Relay does.
 */
export function rebindsBot(group: Pick<WindowGroup, 'bots'> | undefined, view: WindowView | undefined, binding: WindowSessionBinding): boolean {
  return !!group?.bots && !!view && isBotView(view)
    && (!isBotView({ ...view, binding }) || windowSessionIdentity(view.binding) !== windowSessionIdentity(binding));
}
export const windowSessionIdentity = (binding: Pick<WindowSessionBinding, 'hostId' | 'providerId' | 'nativeSessionId'>) =>
  JSON.stringify([binding.hostId, binding.providerId, binding.nativeSessionId]);
/** Every view of the group that is a bot, whether or not the group carries bot details or appears in Bot mode. */
export function botViews(group: WindowGroup): Array<WindowView & { binding: WindowSessionBinding }> {
  return group.window.views.filter(isBotView);
}
/** The bots the one-bot-per-session rule counts: those of a group with bot details that appears in Bot mode. */
export function groupBotViews(group: WindowGroup): Array<WindowView & { binding: WindowSessionBinding }> {
  return group.bots && hasBotAppearance(group) ? botViews(group) : [];
}
export const isWindowBots = (value: unknown): value is WindowBots => Value.Check(WindowBots, value);
export const isWindowPresentation = (value: unknown): value is WindowPresentation => Value.Check(WindowPresentation, value);
export const hasWindowAppearance = (group: WindowGroup): boolean => group.presentation?.window !== false;
/** Bot mode shows every group that is not hidden there, whether or not it carries bot details. */
export const hasBotAppearance = (group: WindowGroup): boolean => group.presentation?.bots !== false;
/** The group a Window, a group or a Relay snapshot describes: every Window is a group with only the Window appearance. */
export function toWindowGroup(value: WorkspaceWindow | { window: WorkspaceWindow; bots?: WindowBots; presentation?: WindowPresentation; manager?: unknown }): WindowGroup {
  if (!('window' in value)) return { window: value };
  return { window: value.window, ...(value.bots ? { bots: value.bots } : {}), ...(value.presentation ? { presentation: value.presentation } : {}) };
}
/** A group from storage or a Relay, its Window decoded from any schema this build reads; a bare Window predates groups. */
export function decodeWindowGroup(value: unknown): WindowGroup | undefined {
  const source = (value && typeof value === 'object' && 'window' in value ? value : { window: value }) as { window: unknown; bots?: unknown; presentation?: unknown };
  const window = decodeWorkspaceWindow(source.window);
  if (!window) return undefined;
  const group = { window, ...(source.bots === undefined ? {} : { bots: source.bots }), ...(source.presentation === undefined ? {} : { presentation: source.presentation }) };
  return isWindowGroup(group) ? group : undefined;
}

export function isWindowGroup(value: unknown): value is WindowGroup {
  if (!Value.Check(WindowGroup, value) || !isWorkspaceWindow(value.window)) return false;
  if (!hasWindowAppearance(value) && !hasBotAppearance(value)) return false;
  const bots = new Set(botViews(value).map(view => view.id));
  return Object.keys(value.bots?.members ?? {}).every(viewId => bots.has(viewId));
}
export const isWindowGroupOperation = (value: unknown): value is WindowGroupOperation => Value.Check(WindowGroupOperation, value);
export const isWindowGroupMutation = (value: unknown): value is WindowGroupMutation => Value.Check(WindowGroupMutation, value);
export const isWindowGroupCreateRequest = (value: unknown): value is WindowGroupCreateRequest => Value.Check(WindowGroupCreateRequest, value)
  && isWindowGroup({ window: value.window, ...(value.bots ? { bots: value.bots } : {}), ...(value.presentation ? { presentation: value.presentation } : {}) });
export const isWindowMergeRequest = (value: unknown): value is WindowMergeRequest => Value.Check(WindowMergeRequest, value);
export const isWindowSplitRequest = (value: unknown): value is WindowSplitRequest => Value.Check(WindowSplitRequest, value);
export const isWindowTransferRequest = (value: unknown): value is WindowTransferRequest => Value.Check(WindowTransferRequest, value);

function fail(code: string, message: string): never { throw new WindowGroupError(code, message); }
/** The group with this presentation, leaving no empty presentation behind. */
function present(group: WindowGroup, presentation: WindowPresentation | Record<string, never>): WindowGroup {
  const { presentation: _previous, ...rest } = group;
  return Object.keys(presentation).length ? { ...rest, presentation: presentation as WindowPresentation } : rest;
}
const LAST_APPEARANCE = 'A group stays visible in Window mode or Bot mode.';
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** Drops the details of views that are no longer bots, such as a closed view or one now showing history. */
export function pruneBotDetails(group: WindowGroup): WindowGroup {
  if (!group.bots) return group;
  const bots = new Set(botViews(group).map(view => view.id));
  return { ...group, bots: { ...group.bots, members: Object.fromEntries(Object.entries(group.bots.members).filter(([viewId]) => bots.has(viewId))) } };
}

function edit(group: WindowGroup, item: WindowGroupEdit): WindowGroup {
  switch (item.type) {
    case 'bots.add':
      if (group.bots) fail('section_exists', 'This group is already a section.');
      return { ...group, bots: { rank: item.rank, members: {} } };
    case 'bots.remove': {
      // Drops the bot details; Bot mode still shows the group unless it is hidden there.
      if (!group.bots) fail('section_missing', 'This group is not a section.');
      const { bots: _bots, ...rest } = group;
      return rest;
    }
    case 'bots.hide':
      if (!hasBotAppearance(group)) fail('bots_hidden', 'This group is already hidden in Bot mode.');
      if (!hasWindowAppearance(group)) fail('last_appearance', LAST_APPEARANCE);
      return present(group, { ...group.presentation, bots: false });
    case 'bots.show': {
      if (hasBotAppearance(group)) fail('bots_shown', 'This group already appears in Bot mode.');
      const { bots: _hidden, ...presentation } = group.presentation!;
      return present(group, presentation);
    }
    case 'window.add': {
      if (hasWindowAppearance(group)) fail('window_exists', 'This group is already a Window.');
      const { window: _hidden, ...presentation } = group.presentation!;
      return present(group, presentation);
    }
    case 'window.remove':
      if (!hasWindowAppearance(group)) fail('window_missing', 'This group is not a Window.');
      if (!hasBotAppearance(group)) fail('last_appearance', LAST_APPEARANCE);
      return present(group, { ...group.presentation, window: false });
    case 'bot.update': {
      const view = group.window.views.find(candidate => candidate.id === item.viewId);
      if (!group.bots || !view || !isBotView(view)) fail('bot_not_found', 'This bot no longer exists.');
      return { ...group, bots: { ...group.bots, members: { ...group.bots.members, [item.viewId]: clone(item.details) } } };
    }
    case 'section.rank':
      if (!group.bots) fail('section_missing', 'This group is not a section.');
      return { ...group, bots: { ...group.bots, rank: item.rank } };
    case 'section.settings': {
      if (!group.bots) fail('section_missing', 'This group is not a section.');
      const { muted: _muted, notifications: _notifications, ...section } = group.bots;
      // Both reminders is the default, so it is stored as nothing.
      return { ...group, bots: { ...section, ...(item.muted ? { muted: true as const } : {}), ...(item.notifications === 'needs_you' ? { notifications: item.notifications } : {}) } };
    }
    default: {
      // Rule 1: a bot keeps its conversation; the title and role details of that session may change. A managed bot never takes view.bind: its feature rebinds it through the layout, like succession.
      if (item.type === 'view.bind' && rebindsBot(group, group.window.views.find(candidate => candidate.id === item.viewId), item.binding)) {
        fail('bot_view', 'A bot keeps its conversation. Open the other session beside it.');
      }
      // A batch advances the revision once, at the end; the delegated edit must not advance it as well.
      return { ...group, window: { ...applyWindowOperation(group.window, item), revision: group.window.revision } };
    }
  }
}

/** Applies one explicit command atomically and advances the Window revision once, as applyWindowOperation does. */
export function applyGroupOperation(source: WindowGroup, operation: WindowGroupOperation): WindowGroup {
  if (!isWindowGroup(source) || !Value.Check(WindowGroupOperation, operation)) throw new WindowLayoutError('invalid_window_operation', 'The group or operation is invalid.');
  if (source.window.revision >= Number.MAX_SAFE_INTEGER) throw new WindowLayoutError('window_revision_limit', 'The Window revision limit has been reached.');
  let result = clone(source);
  // Prune after every edit so details never pass to a different bot that reuses a closed bot's view id.
  for (const item of operation.type === 'batch' ? operation.operations : [operation]) result = pruneBotDetails(edit(result, item));
  result = { ...result, window: { ...result.window, revision: source.window.revision + 1 } };
  if (!isWindowGroup(result)) throw new WindowLayoutError('invalid_window_group', 'The resulting group is invalid.');
  return result;
}

/**
 * Rule 5: a session is at most one bot across a user's groups. Finds a bot of the changed groups whose session is already a bot
 * in another group, or twice among the changed groups, and names the group that has it. Duplicates among unchanged groups are left alone.
 */
export function duplicateBot(unchanged: readonly WindowGroup[], changed: readonly WindowGroup[]): { session: WindowSessionBinding; group: WindowGroup } | undefined {
  const owners = new Map<string, WindowGroup>();
  for (const group of unchanged) for (const view of groupBotViews(group)) owners.set(windowSessionIdentity(view.binding), group);
  for (const group of changed) for (const view of groupBotViews(group)) {
    const key = windowSessionIdentity(view.binding);
    const owner = owners.get(key);
    if (owner) return { session: view.binding, group: owner };
    owners.set(key, group);
  }
  return undefined;
}

/** Adds views as one Window edit, each after the view it is attached to or closes with, so the Window stays valid at every step. */
function appendViews(window: WorkspaceWindow, views: WindowView[]): WorkspaceWindow {
  if (views.some(view => window.views.some(existing => existing.id === view.id))) fail('view_exists', 'The other group already has a view with this identity.');
  if (window.views.length + views.length > WINDOW_VIEW_LIMIT) fail('view_limit', `A group holds at most ${WINDOW_VIEW_LIMIT} views.`);
  if (!views.length) return { ...window, revision: nextRevision(window) };
  const incoming = new Set(views.map(view => view.id)), created = new Set<string>(), pending = [...views], ordered: WindowView[] = [];
  while (pending.length) {
    const index = pending.findIndex(view => [view.attachedTo, view.closeWith].every(parent => !parent || !incoming.has(parent) || created.has(parent)));
    if (index < 0) throw new WindowLayoutError('invalid_window_layout', 'The views refer to each other in a cycle.');
    const [view] = pending.splice(index, 1);
    created.add(view!.id); ordered.push(view!);
  }
  return applyWindowOperation(window, { type: 'batch', operations: ordered.map(view => ({ type: 'view.create' as const, view })) });
}
function nextRevision(window: WorkspaceWindow): number {
  if (window.revision >= Number.MAX_SAFE_INTEGER) throw new WindowLayoutError('window_revision_limit', 'The Window revision limit has been reached.');
  return window.revision + 1;
}
function checked(group: WindowGroup): WindowGroup {
  const result = pruneBotDetails(group);
  if (!isWindowGroup(result)) throw new WindowLayoutError('invalid_window_group', 'The resulting group is invalid.');
  return result;
}

/** The target keeps its identity, title and selection, gains the source's views and bot details, and has every appearance either had. */
export function mergeGroups(targetGroup: WindowGroup, sourceGroup: WindowGroup): WindowGroup {
  const target = clone(targetGroup), source = clone(sourceGroup);
  if (target.window.id === source.window.id) fail('same_group', 'A group cannot be merged into itself.');
  const window = appendViews(target.window, source.window.views);
  const rankOf = target.bots?.rank ?? source.bots?.rank;
  // The target keeps its own settings, as it keeps its title.
  const settings = { ...(target.bots?.muted ? { muted: true as const } : {}), ...(target.bots?.notifications ? { notifications: target.bots.notifications } : {}) };
  const bots = rankOf === undefined ? undefined : { rank: rankOf, members: { ...source.bots?.members, ...target.bots?.members }, ...settings };
  // The merged group appears in each mode where either group appeared.
  const presentation = { ...(hasWindowAppearance(target) || hasWindowAppearance(source) ? {} : { window: false as const }),
    ...(hasBotAppearance(target) || hasBotAppearance(source) ? {} : { bots: false as const }) };
  return checked(present({ window, ...(bots ? { bots } : {}) }, presentation));
}

/** The group keeps the Window, hidden in Bot mode; a new group with the same views becomes the section, hidden in Window mode. */
export function splitGroup(group: WindowGroup, newId: string): { kept: WindowGroup; created: WindowGroup } {
  if (!group.bots || !hasWindowAppearance(group) || !hasBotAppearance(group)) fail('not_linked', 'Only a group that is both a Window and a section can be separated.');
  if (newId === group.window.id) fail('window_exists', 'Window identity is already used.');
  const kept = checked({ window: { ...clone(group.window), revision: nextRevision(group.window) }, presentation: { bots: false } });
  const created = checked({ window: { ...clone(group.window), id: newId, revision: 0 }, bots: clone(group.bots), presentation: { window: false } });
  return { kept, created };
}

/** Moves a bot, its attached views and its details to another section. */
export function transferBot(sourceGroup: WindowGroup, targetGroup: WindowGroup, viewId: string): { source: WindowGroup; target: WindowGroup } {
  const source = clone(sourceGroup), target = clone(targetGroup);
  const view = source.window.views.find(candidate => candidate.id === viewId);
  if (!source.bots || !view || !isBotView(view)) fail('bot_not_found', 'This bot no longer exists.');
  if (!target.bots) fail('section_missing', 'A bot moves only to a section.');
  if (source.window.id === target.window.id) fail('same_group', 'The bot is already in this section.');
  // The views that close with the bot leave with it.
  const closed = applyWindowOperation(source.window, { type: 'view.close', viewId });
  const staying = new Set(closed.views.map(candidate => candidate.id));
  const leaving = source.window.views.filter(candidate => !staying.has(candidate.id));
  if (leaving.some(candidate => candidate.attachedTo && staying.has(candidate.attachedTo))) fail('bot_attached_elsewhere', 'A view that closes with this bot is attached to a view that stays.');
  // A view that closed with something left behind no longer depends on it.
  const moved = leaving.map(candidate => {
    if (!candidate.closeWith || !staying.has(candidate.closeWith)) return candidate;
    const { closeWith: _closeWith, ...rest } = candidate;
    return rest;
  });
  const details = Object.fromEntries(moved.filter(candidate => Object.hasOwn(source.bots!.members, candidate.id)).map(candidate => [candidate.id, source.bots!.members[candidate.id]!]));
  return {
    source: checked({ ...source, window: closed }),
    target: checked({ ...target, window: appendViews(target.window, moved), bots: { ...target.bots, members: { ...target.bots.members, ...details } } }),
  };
}
