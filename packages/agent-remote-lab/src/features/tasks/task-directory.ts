import { BOARD_ITEM_CONFLICT, botSubSessions, heldByBackground, liveSubSessionActivity, mainSessionBusy, taskView, type SubSessionLive, type TaskView, type Team, type WindowGroup, type BoardItem } from '@orchardworks/agent-remote-protocol';
import type { PageView, SideCard, TaskDirectory } from '@orchardworks/agent-client-web/react';
import type { Translate } from '@orchardworks/agent-client';

/** A worker session the page can open: a task's Leader once its session exists. */
export interface TaskWorker {
  hostId: string; providerId: string; nativeSessionId: string; title: string;
  /** The bot session a sub-session works for; absent for a standing bot's own main session. */
  owner?: { hostId: string; providerId: string; nativeSessionId: string };
}

export function taskWorker(tasks: readonly Team[] | undefined, taskId: string): TaskWorker | undefined {
  const team = tasks?.find(item => item.id === taskId && !!item.task), worker = team?.members[0];
  if (!team || !worker || worker.creation !== 'ready' || !worker.nativeSessionId) return undefined;
  const owner = team.members[1];
  return { hostId: worker.hostId, providerId: worker.providerId, nativeSessionId: worker.nativeSessionId, title: team.task?.title ?? team.title,
    ...(team.task?.startedBy !== 'person' && owner?.nativeSessionId ? { owner: { hostId: owner.hostId, providerId: owner.providerId, nativeSessionId: owner.nativeSessionId } } : {}) };
}

/** The sub-session a bot started that a session is the worker of: the bot session it works for, its state and its goal. A Side the person started is none. */
export function workSessionOf(tasks: readonly Team[] | undefined, session: { hostId?: string; providerId: string; nativeSessionId: string }) {
  const team = (tasks ?? []).find(item => item.task && item.task.startedBy !== 'person' && item.members[0]?.nativeSessionId === session.nativeSessionId && item.members[0].providerId === session.providerId
    && (session.hostId === undefined || item.members[0].hostId === session.hostId));
  if (!team) return undefined;
  const view = taskView(team);
  return { taskId: team.id, title: view.title, owner: view.owner, state: view.state, ...(view.goal ? { goal: view.goal.objective } : {}) };
}

/** A bot session's own sub-sessions as its list shows them (`botSubSessions`). */
const subSessionsOf = (tasks: readonly Team[] | undefined, owner: { hostId?: string; providerId: string; nativeSessionId: string }) => botSubSessions(tasks ?? [], owner);

/**
 * How many sub-sessions a bot session started are working now (queued included): the delegated work its presence shows. The Relay's Teams list them; each is read
 * with what its own Host says of its session now (`live`, pushed within seconds), so the count follows a turn that starts or a process that is gone at once.
 */
export const workingSubSessions = (tasks: readonly Team[] | undefined, owner: { hostId: string; providerId: string; nativeSessionId: string }, live?: (worker: TaskView['worker']) => SubSessionLive | undefined): number =>
  subSessionsOf(tasks, owner).filter(team => { const view = taskView(team); return liveSubSessionActivity(view, live?.(view.worker), heldByBackground(team)) === 'working'; }).length;

/**
 * The minutes a bot's main session has been in its turn when it is busy too long (operating model 2.5: one step over 2 min or one turn
 * over 10), from its inbox seat in the Relay's Teams; undefined otherwise.
 */
export function mainSessionBusyMinutes(tasks: readonly Team[] | undefined, session: { hostId: string; providerId: string; nativeSessionId: string }, now: number): number | undefined {
  const seat = (tasks ?? []).find(team => team.inbox && team.status === 'active' && team.members[0]?.hostId === session.hostId && team.members[0].providerId === session.providerId
    && team.members[0].nativeSessionId === session.nativeSessionId)?.members[0];
  if (seat?.activity !== 'busy' || seat.busySince === undefined) return undefined;
  const busy = mainSessionBusy({ now, busySince: seat.busySince, ...(seat.stepSince === undefined ? {} : { stepSince: seat.stepSince }) });
  return busy && Math.max(1, Math.floor(busy.turnMs / 60_000));
}

/** What a side's answer says when the person brings it back into the conversation: their own words, quoting the answer. */
export const bringBackText = (card: SideCard, t: Translate): string => `${t('timeline.side.quote', { title: card.title })}\n\n${card.summary.split('\n').map(line => `> ${line}`).join('\n')}`;

/** The sub-sessions and the bots' inboxes, as the Relay lists them. A sub-session's card opens its session the way the page opens any session. */
export function taskDirectory(tasks: readonly Team[] | undefined, open: (worker: TaskWorker) => void, act: TaskDirectory['act'] = async () => {}, groups: readonly WindowGroup[] = [], setChief?: TaskDirectory['setChief'], ask?: TaskDirectory['ask'], writeBoard?: TaskDirectory['writeBoard'], bringBack?: TaskDirectory['bringBack'], setPrimary?: TaskDirectory['setPrimary']): TaskDirectory {
  const standing = () => groups.flatMap(group => Object.entries(group.bots?.members ?? {}).flatMap(([viewId, item]) => item.botId ? [{ botId: item.botId, viewId, ...(item.picture ? { picture: item.picture } : {}), name: item.name ?? item.botId, ...(item.chief ? { chief: item.chief } : {}), ...(item.primary ? { primary: true } : {}) }] : []));
  const inbox = (botId: string) => (tasks ?? []).find(team => team.status === 'active' && team.inbox?.botId === botId);
  const subSession = (id: string) => (tasks ?? []).find(team => team.task?.subSessionId === id);
  /** Every page a standing bot keeps, newest write first, with the bot that holds it. */
  const pagesOf = (botId: string): PageView[] => {
    const bot = standing().find(item => item.botId === botId)?.name ?? botId;
    return [...inbox(botId)?.inbox?.pages ?? []].sort((a, b) => b.updatedAt - a.updatedAt).map(page => ({ ...page, botId, bot }));
  };
  /** The session a bot works in that the page can open: a standing bot's main session, or a sub-session's own session. */
  const sessionOf = (botId: string): TaskWorker | undefined => {
    const team = inbox(botId), seat = team?.members[0];
    if (team && seat?.nativeSessionId) return { hostId: seat.hostId, providerId: seat.providerId, nativeSessionId: seat.nativeSessionId, title: standing().find(bot => bot.botId === botId)?.name ?? seat.name };
    const task = subSession(botId);
    return task ? taskWorker(tasks, task.id) : undefined;
  };
  return {
    // A sub-session a bot started, found by its session; a Side the person started is the person's own conversation and is none.
    workSessionOf: session => workSessionOf(tasks, session),
    canOpen: taskId => !!taskWorker(tasks, taskId),
    open: taskId => { const worker = taskWorker(tasks, taskId); if (worker) open(worker); },
    act,
    owned: owner => subSessionsOf(tasks, owner).map(taskView).sort((a, b) => b.updatedAt - a.updatedAt),
    // A bot's standing bots are the ones whose record names it as their chief.
    staff: botId => groups.flatMap(group => Object.values(group.bots?.members ?? {}).flatMap(item => item.chief === botId && item.botId ? [{ botId: item.botId, name: item.name ?? item.botId }] : [])),
    // The chief a bot has now, and the other standing bots it may move to: not itself, and not one of its own staff, which would make a loop.
    chief: botId => {
      const bots = standing(), up = (id: string | undefined): boolean => !!id && (id === botId || up(bots.find(bot => bot.botId === id)?.chief));
      const chief = bots.find(bot => bot.botId === bots.find(item => item.botId === botId)?.chief);
      return { ...(chief ? { current: { botId: chief.botId, name: chief.name } } : {}), choices: bots.filter(bot => !up(bot.botId)).map(({ botId: id, name }) => ({ botId: id, name })) };
    },
    ...(setChief ? { setChief } : {}),
    pagesOf,
    // The team pages of the bot whose main session this is and of its staff, which show as cards in the conversation.
    pages: from => {
      const mine = (tasks ?? []).find(team => team.status === 'active' && team.inbox && team.members[0]?.providerId === from.providerId && team.members[0].nativeSessionId === from.nativeSessionId)?.inbox?.botId;
      if (!mine) return [];
      return [mine, ...standing().filter(bot => bot.chief === mine).map(bot => bot.botId)].flatMap(botId => pagesOf(botId).filter(page => page.team));
    },
    // Only a bot that reports to the person can be primary.
    primary: botId => { const bot = standing().find(item => item.botId === botId); return { current: !!bot?.primary, eligible: !!bot && !bot.chief }; },
    ...(setPrimary ? { setPrimary } : {}),
    bots: () => standing().map(({ botId, name }) => ({ botId, name })),
    // A bot as the roster draws it: its name, and its avatar from its view id or its stored picture.
    botFace: botId => { const bot = standing().find(item => item.botId === botId); return bot ? { name: bot.name, avatarId: bot.viewId, ...(bot.picture ? { picture: bot.picture } : {}) } : undefined; },
    ...(ask ? { ask } : {}),
    ...(bringBack ? { bringBack } : {}),
    // The sides asked from a conversation that have reported; their results never reach it as input.
    sides: from => (tasks ?? []).filter(team => team.task?.startedBy === 'person' && team.task.result && team.members[1]?.providerId === from.providerId && team.members[1].nativeSessionId === from.nativeSessionId)
      .map(team => ({ taskId: team.id, title: team.task!.title, status: team.task!.result!.outcome === 'finished' ? 'done' as const : 'failed' as const, summary: team.task!.result!.text, at: team.task!.result!.at }))
      .sort((a, b) => a.at - b.at),
    // What the person asked from a conversation, from the answer sessions that conversation has; oldest first.
    asks: from => (tasks ?? []).filter(team => team.ask && team.ask.from.providerId === from.providerId && team.ask.from.nativeSessionId === from.nativeSessionId)
      .flatMap(team => team.ask!.entries.map(entry => { const answering = standing().find(bot => bot.botId === team.ask!.botId); return ({ id: entry.id, botId: team.ask!.botId, bot: answering?.name ?? team.members[0]?.name ?? team.title,
        // The answering bot's avatar as the roster draws it: from its view id, or its stored picture.
        ...(answering ? { avatarId: answering.viewId, ...(answering.picture ? { picture: answering.picture } : {}) } : {}),
        text: entry.text, at: entry.at, ...(entry.answer ? { answer: entry.answer } : {}) }); }))
      .sort((a, b) => a.at - b.at),
    // The sessions a bot has open to answer mentions now (an hour after the last question the Relay retires them).
    answering: botId => (tasks ?? []).filter(team => team.ask?.botId === botId && team.status === 'active')
      .map(team => ({ teamId: team.id, conversation: team.ask!.from.name, lastAt: team.ask!.lastAt, count: team.ask!.entries.length }))
      .sort((a, b) => b.lastAt - a.lastAt),
    workLog: botId => [...inbox(botId)?.inbox?.worklog ?? []].reverse(),
    boardOf: botId => inbox(botId)?.inbox?.board,
    previousBoards: botId => (tasks ?? []).flatMap(team => team.status === 'archived' && team.inbox?.botId === botId && team.inbox.board
      ? [{ id: team.id, board: team.inbox.board }] : []),
    botName: botId => standing().find(bot => bot.botId === botId)?.name ?? subSession(botId)?.task?.title,
    // The bot's standing staff, and its live sub-sessions (the ones its main session owns).
    assignees: botId => {
      const seat = inbox(botId)?.members[0];
      const working = (tasks ?? []).filter(team => team.task?.subSessionId && team.task.startedBy !== 'person' && team.task.state !== 'ended' && !!seat
        && team.members[1]?.providerId === seat.providerId && team.members[1].nativeSessionId === seat.nativeSessionId).map(team => ({ botId: team.task!.subSessionId!, name: team.task!.title }));
      return [...standing().filter(bot => bot.chief === botId).map(({ botId: id, name }) => ({ botId: id, name })), ...working];
    },
    canOpenBot: botId => !!sessionOf(botId),
    openBot: botId => { const worker = sessionOf(botId); if (worker) open(worker); },
    // Capture the inbox the person saw, including its seat. Never downgrade a missing observation to an ordinary edit.
    ...(writeBoard ? { writeBoard: async (botId, edit) => {
      const change = edit.items?.find(entry => entry.key !== undefined);
      if (!change) return writeBoard(botId, edit);
      const team = inbox(botId), seat = team?.members[0], board = team?.inbox?.board;
      const item = board?.items.find(row => row.key === change.key);
      if (!team || !seat?.nativeSessionId || !item || item.version !== change.version || edit.items?.length !== 1 || edit.plan)
        throw new Error(BOARD_ITEM_CONFLICT);
      return writeBoard(botId, { ...edit, ifItem: { teamId: team.id, seatId: seat.id, hostId: seat.hostId,
        providerId: seat.providerId, nativeSessionId: seat.nativeSessionId, planVersion: board?.plan?.version ?? 0, item } });
    } } : {}),
    // A standing bot's inbox is bound to its session; its board travels on it.
    board: bot => [...(tasks ?? []).find(team => team.status === 'active' && team.inbox && team.members[0]?.providerId === bot.providerId && team.members[0].nativeSessionId === bot.nativeSessionId)?.inbox?.board?.items ?? []]
      .sort((a: BoardItem, b: BoardItem) => b.updatedAt - a.updatedAt),
  };
}
