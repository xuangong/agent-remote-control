import { act } from 'react';
const act_ = (work: () => void) => act(async () => work());
import { describe, expect, it, vi } from 'vitest';
import type { BoardItem, Team, TeamTask, WindowGroup } from '@orchardworks/agent-remote-protocol';
import { TaskDirectoryContext } from '@orchardworks/agent-client-web/react';
import { render } from '../../test/setup.js';
import { SubSessionsList } from '../../conversation/assistant/SubSessionsList.js';
import { bringBackText, mainSessionBusyMinutes, taskDirectory, workingSubSessions } from './task-directory.js';

describe('a bot\'s main session busy too long, as its card reads it (operating model 2.5)', () => {
  const session = { hostId: 'mac', providerId: 'claude', nativeSessionId: 'main' }, now = 60 * 60_000;
  const inbox = (seat: Record<string, unknown>) => [{ id: 't', status: 'active', inbox: { botId: 'b_' + '1'.repeat(32) }, messages: [],
    members: [{ ...session, id: 'm', creation: 'ready', ...seat }] }] as unknown as Team[];
  it('gives the minutes of the turn once past a limit, and nothing within the limits, while idle, or for another session', () => {
    expect(mainSessionBusyMinutes(inbox({ activity: 'busy', busySince: now - 12 * 60_000, stepSince: now - 10_000 }), session, now)).toBe(12);
    expect(mainSessionBusyMinutes(inbox({ activity: 'busy', busySince: now - 4 * 60_000, stepSince: now - 3 * 60_000 }), session, now)).toBe(4);
    expect(mainSessionBusyMinutes(inbox({ activity: 'busy', busySince: now - 4 * 60_000, stepSince: now - 10_000 }), session, now)).toBeUndefined();
    expect(mainSessionBusyMinutes(inbox({ activity: 'idle' }), session, now)).toBeUndefined();
    expect(mainSessionBusyMinutes(inbox({ activity: 'busy', busySince: 0 }), { ...session, nativeSessionId: 'other' }, now)).toBeUndefined();
  });
});
import { translator } from '@orchardworks/agent-client';

function taskTeam(id: string, task: Partial<TeamTask>, worker: { ready?: boolean; owner?: string } = {}): Team {
  const member = { hostId: 'mac', providerId: 'claude', responsibility: '', activity: 'idle' as const, summary: '', updatedAt: 1 };
  return { id, operationId: id, revision: 1, title: 'T', status: 'active', createdAt: 1, updatedAt: 1, source: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'main', title: 'Chief' }, messages: [],
    members: [{ ...member, id: `${id}-w`, role: 'leader', name: 'Worker', creation: worker.ready === false ? 'pending' : 'ready', ...(worker.ready === false ? {} : { nativeSessionId: `${id}-session` }) },
      { ...member, id: `${id}-o`, role: 'requester', name: 'Chief', creation: 'ready', nativeSessionId: worker.owner ?? 'main' }],
    task: { title: `Task ${id}`, brief: 'B', state: 'working', createdAt: 1, updatedAt: 1, ...task } as TeamTask } as Team;
}

describe('the sub-session directory', () => {
  it('opens a task\'s worker once its session exists, and lists a session\'s own tasks newest first', () => {
    const open = vi.fn();
    const directory = taskDirectory([taskTeam('a', { updatedAt: 1 }), taskTeam('b', { updatedAt: 5 }, { ready: false }), taskTeam('c', {}, { owner: 'other' })], open);
    expect(directory.canOpen('a')).toBe(true);
    expect(directory.canOpen('b')).toBe(false);
    directory.open('b');
    directory.open('a');
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith({ hostId: 'mac', providerId: 'claude', nativeSessionId: 'a-session', title: 'Task a', owner: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'main' } });
    expect(directory.owned({ providerId: 'claude', nativeSessionId: 'main' }).map(task => [task.taskId, task.state])).toEqual([['b', 'queued'], ['a', 'working']]);
  });

  it('keeps a routine\'s runs out of its bot\'s sub-sessions: they show under their routine, working or ended', () => {
    const run = (id: string, state: TeamTask['state']) => ({ ...taskTeam(id, { state, triage: true }), operationId: `routine:chain-${id}` });
    const directory = taskDirectory([taskTeam('a', {}), run('w', 'working'), run('e', 'ended')], () => {});
    expect(directory.owned({ providerId: 'claude', nativeSessionId: 'main' }).map(task => task.taskId)).toEqual(['a']);
  });

  it('counts the sub-sessions working for a bot session: working or queued, its own, never a routine\'s run or a person\'s side', () => {
    const teams = [taskTeam('w', {}), taskTeam('q', {}, { ready: false }), taskTeam('i', { state: 'idle' }), taskTeam('n', { state: 'needs_input' }), taskTeam('e', { state: 'ended' }),
      taskTeam('s', { startedBy: 'person' }), taskTeam('x', {}, { owner: 'other' }), { ...taskTeam('r', { triage: true }), operationId: 'routine:chain-r' }];
    expect(workingSubSessions(teams, { hostId: 'mac', providerId: 'claude', nativeSessionId: 'main' })).toBe(2);
    expect(workingSubSessions(teams, { hostId: 'other-mac', providerId: 'claude', nativeSessionId: 'main' })).toBe(0);
    expect(workingSubSessions(undefined, { hostId: 'mac', providerId: 'claude', nativeSessionId: 'main' })).toBe(0);
  });

  it('reads each sub-session with what its Host says now: a turn that starts counts at once, a process that is gone stops counting', () => {
    const owner = { hostId: 'mac', providerId: 'claude', nativeSessionId: 'main' };
    const teams = [taskTeam('started', { state: 'idle' }), taskTeam('gone', {}), taskTeam('released', {}), taskTeam('kept', {})];
    const live = (worker: { nativeSessionId?: string }) => ({
      'started-session': { host: 'online', state: 'running', resident: true },
      'gone-session': { host: 'offline', state: 'offline' },
      'released-session': { host: 'online', state: 'idle', resident: false },
    } as const)[worker.nativeSessionId as 'started-session'];
    expect(workingSubSessions(teams, owner, live)).toBe(2);
  });

  it('knows a session to be a sub-session of a bot from the Teams: its bot session, state and goal; a Side the person started is none', () => {
    const goal = { objective: 'Ship the board', mechanism: 'loop', status: 'active', iterations: 0, tokensUsed: 0, startedAt: 1, updatedAt: 1 } as TeamTask['goal'];
    const directory = taskDirectory([taskTeam('a', { goal }), taskTeam('s', { startedBy: 'person' }), taskTeam('q', {}, { ready: false })], () => {});
    expect(directory.workSessionOf!({ hostId: 'mac', providerId: 'claude', nativeSessionId: 'a-session' })).toEqual({ taskId: 'a', title: 'Task a', owner: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'main' }, state: 'working', goal: 'Ship the board' });
    expect(directory.workSessionOf!({ providerId: 'claude', nativeSessionId: 'a-session' })?.taskId).toBe('a');
    expect(directory.workSessionOf!({ hostId: 'other', providerId: 'claude', nativeSessionId: 'a-session' })).toBeUndefined();
    expect(directory.workSessionOf!({ hostId: 'mac', providerId: 'claude', nativeSessionId: 's-session' })).toBeUndefined();
    expect(directory.workSessionOf!({ hostId: 'mac', providerId: 'claude', nativeSessionId: 'main' })).toBeUndefined();
  });

  it('groups a bot\'s sub-sessions in its details, and a row opens the session', async () => {
    const open = vi.fn();
    const teams = [taskTeam('w', {}), taskTeam('n', { state: 'needs_input', waiting: { reason: 'interaction', text: 'Run npm test?', since: 2 } }),
      taskTeam('i', { state: 'idle', result: { outcome: 'finished', text: 'Logs attached.', at: 3 } }), taskTeam('e', { state: 'ended', result: { outcome: 'finished', text: 'Done.', at: 3 } })];
    const directory = taskDirectory(teams, open);
    const container = await render(<TaskDirectoryContext.Provider value={directory}><SubSessionsList now={60_000} subSessions={directory.owned({ providerId: 'claude', nativeSessionId: 'main' })} /></TaskDirectoryContext.Provider>);
    expect([...container.querySelectorAll('section')].map(section => [section.getAttribute('aria-label'), [...section.querySelectorAll('li')].length]))
      .toEqual([['Needs you', 1], ['Working', 1], ['Idle', 1], ['Ended', 1]]);
    await act(async () => [...container.querySelectorAll<HTMLButtonElement>('.lab-detail-row-main')].find(button => button.querySelector('.ui-list-row-title')?.textContent === 'Task n')!.click());
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ nativeSessionId: 'n-session' }));
  });

  it('lists working sub-sessions and those idle or ended within half an hour, newest first, and the older ones behind Earlier, searchable', async () => {
    const minute = 60_000, now = 1_000 * minute;
    const teams = [taskTeam('old', { state: 'ended', updatedAt: now - 90 * minute, result: { outcome: 'finished', text: 'Done.', at: 3 } }),
      taskTeam('busy', { updatedAt: now - 50 * minute }), taskTeam('fresh', { state: 'ended', updatedAt: now - 2 * minute, result: { outcome: 'finished', text: 'Done.', at: 3 } }),
      taskTeam('later', { state: 'ended', updatedAt: now - 1 * minute, result: { outcome: 'finished', text: 'Done.', at: 3 } }),
      taskTeam('resting', { state: 'idle', updatedAt: now - 40 * minute })];
    const directory = taskDirectory(teams, () => {});
    const container = await render(<TaskDirectoryContext.Provider value={directory}><SubSessionsList now={now} subSessions={directory.owned({ providerId: 'claude', nativeSessionId: 'main' })} /></TaskDirectoryContext.Provider>);
    const titles = (root: ParentNode) => [...root.querySelectorAll('.ui-list-row-title')].map(title => title.textContent);
    expect([...container.querySelectorAll('section')].map(section => [section.getAttribute('aria-label'), titles(section)]))
      .toEqual([['Working', ['Task busy']], ['Ended', ['Task later', 'Task fresh']]]);
    const earlier = container.querySelector<HTMLButtonElement>('.lab-details-earlier .orchard-disclosure-button')!;
    expect(earlier.textContent).toBe('Earlier 2');
    await act_(() => earlier.click());
    expect(titles(container.querySelector('.lab-details-earlier')!)).toEqual(['Task resting', 'Task old']);
    const search = container.querySelector<HTMLInputElement>('.lab-details-earlier input[type="search"]')!;
    await act_(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'old'); search.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(titles(container.querySelector('.lab-details-earlier')!)).toEqual(['Task old']);
  });

  it('stops a live sub-session from its row, offers nothing on an ended one, and never offers Keep or Mark done', async () => {
    const act = vi.fn(async () => {});
    const directory = taskDirectory([taskTeam('w', {}), taskTeam('i', { state: 'idle' }), taskTeam('e', { state: 'ended', result: { outcome: 'finished', text: 'Done.', at: 3 } })], () => {}, act);
    const container = await render(<TaskDirectoryContext.Provider value={directory}><SubSessionsList now={60_000} subSessions={directory.owned({ providerId: 'claude', nativeSessionId: 'main' })} /></TaskDirectoryContext.Provider>);
    const rows = [...container.querySelectorAll('li')];
    for (const row of rows) await act_(() => row.querySelector<HTMLButtonElement>('.lab-detail-row-toggle')!.click());
    expect(rows.map(row => [...row.querySelectorAll('.lab-details-actions button')].map(button => button.textContent))).toEqual([['Stop'], ['Stop'], []]);
    await act_(() => rows[0]!.querySelector<HTMLButtonElement>('.lab-details-actions button')!.click());
    expect(act).toHaveBeenCalledWith('w', 'stop_sub_session');
  });

  it('keeps a person\'s side out of its bot\'s list and gives its result as a card beside the conversation', () => {
    const directory = taskDirectory([taskTeam('s', { startedBy: 'person', state: 'idle', result: { outcome: 'finished', text: 'A word counter.', at: 7 } }), taskTeam('b', {})], () => {});
    expect(directory.owned({ providerId: 'claude', nativeSessionId: 'main' }).map(item => item.taskId)).toEqual(['b']);
    expect(directory.sides!({ providerId: 'claude', nativeSessionId: 'main' })).toEqual([{ taskId: 's', title: 'Task s', status: 'done', summary: 'A word counter.', at: 7 }]);
  });

  describe('the boards of bots', () => {
    const id = (n: number) => 'b_' + String(n).repeat(32);
    const groups = [{ window: { id: 'g', title: 'g', revision: 1, views: [] }, bots: { rank: 'm', members: { v1: { botId: id(1), name: 'Chief' }, v2: { botId: id(2), name: 'Tracker', chief: id(1) } } } }] as unknown as WindowGroup[];
    const item = (key: number, status: BoardItem['status'], updatedAt: number): BoardItem => ({ key, title: `Item ${key}`, status, assignee: 'self', links: [], version: 1, changedAt: {}, updatedBy: 'person', updatedAt });
    const inbox = (bot: number, session: string, items: BoardItem[]): Team => ({ ...taskTeam(`i${bot}`, {}), task: undefined, members: [{ ...taskTeam(`i${bot}`, {}).members[1]!, name: `Bot ${bot}`, nativeSessionId: session }],
      inbox: { botId: id(bot), board: { next: 9, items, plan: { text: 'Plan.', version: 1, changes: [] } } } } as Team);

    it('binds cancellation to the displayed inbox, seat and item and never submits a missing observation', async () => {
      const original = item(1, 'working', 2), team = inbox(1, 'chief', [original]);
      const send = vi.fn(async () => ({ items: [] }));
      const directory = taskDirectory([team], () => {}, undefined, groups, undefined, undefined, send);
      const change = { key: 1, version: 1, status: 'cancelled' as const };
      await directory.writeBoard!(id(1), { items: [change] });
      const seat = team.members[0]!;
      expect(send).toHaveBeenCalledWith(id(1), { items: [change], ifItem: { teamId: team.id, seatId: seat.id, hostId: seat.hostId,
        providerId: seat.providerId, nativeSessionId: 'chief', planVersion: 1, item: original } });
      await expect(directory.writeBoard!(id(2), { items: [change] })).rejects.toThrow('Board or item changed');
      expect(send).toHaveBeenCalledTimes(1);
    });

    it('ignores a retired seat in the cached phone roster even when listed first', () => {
      const stale = inbox(1, 'previous', [item(1, 'waiting', 1)]);
      stale.status = 'archiving';
      const directory = taskDirectory([stale, inbox(1, 'chief', [item(2, 'working', 2)])], () => {}, undefined, groups);
      expect(directory.boardOf!(id(1))?.items.map(entry => entry.key)).toEqual([2]);
      expect(directory.board!({ providerId: 'claude', nativeSessionId: 'previous' })).toEqual([]);
      stale.status = 'archived';
      expect(directory.previousBoards!(id(1))).toEqual([{ id: stale.id, board: stale.inbox!.board }]);
      expect(directory.previousBoards!(id(2))).toEqual([]);
    });

    it('gives a standing bot\'s whole board by its id, and its items newest first by its session', () => {
      const teams = [inbox(1, 'chief', [item(1, 'done', 9), item(2, 'waiting', 5), item(3, 'working', 7)])];
      const directory = taskDirectory(teams, () => {}, undefined, groups);
      expect(directory.boardOf!(id(1))?.plan?.text).toBe('Plan.');
      expect(directory.boardOf!(id(1))?.items.map(entry => entry.key)).toEqual([1, 2, 3]);
      expect(directory.boardOf!(id(7))).toBeUndefined();
      expect(directory.board!({ providerId: 'claude', nativeSessionId: 'chief' }).map(entry => entry.key)).toEqual([1, 3, 2]);
    });

    it('names assignees, standing or a sub-session, offers the standing staff and the live sub-sessions, and opens the session doing an item', () => {
      const working = { ...taskTeam('t1', { subSessionId: 's_' + '5'.repeat(32), title: 'Regression' }, { owner: 'chief' }) }, finished = taskTeam('t2', { subSessionId: 's_' + '6'.repeat(32), title: 'Old run', state: 'ended', result: { outcome: 'finished', text: 'Ok.', at: 3 } }, { owner: 'chief' });
      const strangers = taskTeam('t3', { subSessionId: 's_' + '7'.repeat(32), title: 'Other chief' }, { owner: 'someone' });
      const open = vi.fn();
      const directory = taskDirectory([inbox(1, 'chief', []), inbox(2, 'tracker', []), working, finished, strangers], open, undefined, groups);
      expect(directory.botName!(id(2))).toBe('Tracker');
      expect(directory.botName!('s_' + '6'.repeat(32))).toBe('Old run');
      expect(directory.assignees!(id(1))).toEqual([{ botId: id(2), name: 'Tracker' }, { botId: 's_' + '5'.repeat(32), name: 'Regression' }]);
      expect(directory.canOpenBot!(id(2))).toBe(true);
      expect(directory.canOpenBot!(id(9))).toBe(false);
      directory.openBot!(id(2));
      directory.openBot!('s_' + '5'.repeat(32));
      expect(open.mock.calls).toEqual([[{ hostId: 'mac', providerId: 'claude', nativeSessionId: 'tracker', title: 'Tracker' }], [{ hostId: 'mac', providerId: 'claude', nativeSessionId: 't1-session', title: 'Regression', owner: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'chief' } }]]);
    });
  });

  it('lists a bot\'s standing staff, from their records', () => {
    const groups = [{ window: { id: 'g', views: [] }, bots: { rank: 'm', members: { a: { botId: 'b_' + '1'.repeat(32), name: 'Chief' }, b: { botId: 'b_' + '2'.repeat(32), name: 'Scribe', chief: 'b_' + '1'.repeat(32) } } } }] as never;
    const directory = taskDirectory([], () => {}, undefined, groups);
    expect(directory.staff!('b_' + '1'.repeat(32))).toEqual([{ botId: 'b_' + '2'.repeat(32), name: 'Scribe' }]);
    expect(directory.staff!('b_' + '2'.repeat(32))).toEqual([]);
  });

  it('names a bot\'s chief and the standing bots it may move to: not itself and not its own staff', async () => {
    const id = (n: number) => 'b_' + String(n).repeat(32);
    const groups = [{ window: { id: 'g', title: 'g', revision: 1, views: [] }, bots: { rank: 'm', members: {
      v1: { botId: id(1), name: 'Chief' }, v2: { botId: id(2), name: 'Tracker', chief: id(1) }, v3: { botId: id(3), name: 'Reviewer', chief: id(2) }, v4: { botId: id(4), name: 'Scribe' } } } }] as unknown as WindowGroup[];
    const moved: Array<[string, string | null]> = [];
    const directory = taskDirectory([], () => {}, async () => {}, groups, async (botId, chief) => { moved.push([botId, chief]); });
    expect(directory.chief!(id(2))).toEqual({ current: { botId: id(1), name: 'Chief' }, choices: [{ botId: id(1), name: 'Chief' }, { botId: id(4), name: 'Scribe' }] });
    expect(directory.chief!(id(4))).toEqual({ choices: [{ botId: id(1), name: 'Chief' }, { botId: id(2), name: 'Tracker' }, { botId: id(3), name: 'Reviewer' }] });
    await directory.setChief!(id(3), null);
    expect(moved).toEqual([[id(3), null]]);
    expect(taskDirectory([], () => {}).setChief).toBeUndefined();
  });

  describe('the answer sessions of mentions', () => {
    const id = (n: number) => 'b_' + String(n).repeat(32);
    const groups = [{ window: { id: 'g', title: 'g', revision: 1, views: [] }, bots: { rank: 'm', members: { v1: { botId: id(1), name: 'Reviewer' }, v2: { botId: id(2), name: 'Tracker' } } } }] as unknown as WindowGroup[];
    const session = (teamId: string, bot: string, conversation: string, status: 'active' | 'archived', entries: Array<{ id: string; at: number; answer?: string }>): Team => {
      const member = { id: `${teamId}-m`, hostId: 'mac', providerId: 'claude', role: 'leader' as const, name: 'Bot', responsibility: '', creation: 'ready' as const, activity: 'idle' as const, summary: '', updatedAt: 1, nativeSessionId: `${teamId}-s` };
      return { id: teamId, operationId: teamId, revision: 1, title: 'Answers', status, createdAt: 1, updatedAt: 1, source: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'main', title: 'Bot' }, messages: [], members: [member],
        ask: { botId: bot, from: { hostId: 'mac', providerId: 'claude', nativeSessionId: conversation, name: `Conversation ${conversation}` }, lastAt: Math.max(...entries.map(entry => entry.at)),
          entries: entries.map(entry => ({ id: entry.id, text: `Question ${entry.id}`, at: entry.at, ...(entry.answer ? { answer: { text: entry.answer, at: entry.at + 1 } } : {}) })) } } as Team;
    };
    const teams = [session('a', id(1), 'x', 'active', [{ id: 'q1', at: 10, answer: 'Fine.' }, { id: 'q3', at: 30 }]), session('b', id(2), 'x', 'active', [{ id: 'q2', at: 20, answer: 'Two open.' }]),
      session('c', id(1), 'y', 'archived', [{ id: 'q4', at: 5 }]), session('d', id(1), 'z', 'active', [{ id: 'q5', at: 40 }])];

    it('lists what a conversation asked, oldest first, with the bot\'s name and its answer when it has one', () => {
      const directory = taskDirectory(teams, () => {}, async () => {}, groups);
      expect(directory.asks!({ providerId: 'claude', nativeSessionId: 'x' }).map(line => [line.id, line.bot, line.text, line.answer?.text])).toEqual([
        ['q1', 'Reviewer', 'Question q1', 'Fine.'], ['q2', 'Tracker', 'Question q2', 'Two open.'], ['q3', 'Reviewer', 'Question q3', undefined]]);
      expect(directory.asks!({ providerId: 'claude', nativeSessionId: 'nowhere' })).toEqual([]);
      expect(directory.asks!({ providerId: 'codex', nativeSessionId: 'x' })).toEqual([]);
    });

    it('lists a bot\'s open answer sessions, newest first, without the retired ones', () => {
      const directory = taskDirectory(teams, () => {}, async () => {}, groups);
      expect(directory.answering!(id(1))).toEqual([{ teamId: 'd', conversation: 'Conversation z', lastAt: 40, count: 1 }, { teamId: 'a', conversation: 'Conversation x', lastAt: 30, count: 2 }]);
      expect(directory.answering!(id(2)).map(item => item.teamId)).toEqual(['b']);
    });

    it('lists a bot\'s work log newest first, and a list that renders as dated entries that open to the answer', async () => {
      const entry = (seq: number, answer: string) => ({ seq, at: Date.parse('2026-11-28T10:00:00Z') + seq * 1000, where: 'Notes', question: `Q${seq}`, answer });
      const member = { id: 'seat', hostId: 'mac', providerId: 'claude', role: 'requester' as const, name: 'Bot', responsibility: '', creation: 'ready' as const, activity: 'idle' as const, summary: '', updatedAt: 1, nativeSessionId: 'main-1' };
      const inbox = { id: 'inbox', operationId: 'inbox', revision: 1, title: 'Inbox', status: 'active', createdAt: 1, updatedAt: 1, source: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'main-1', title: 'Bot' }, messages: [], members: [member],
        inbox: { botId: id(1), worklog: [entry(1, 'One.'), entry(2, 'Two.')] } } as unknown as Team;
      const directory = taskDirectory([inbox, ...teams], () => {}, async () => {}, groups);
      expect(directory.workLog!(id(1)).map(item => item.seq)).toEqual([2, 1]);
      expect(directory.workLog!(id(2))).toEqual([]);
      const { WorkLogList } = await import('../../conversation/assistant/WorkLogList.js');
      const container = await render(<WorkLogList entries={directory.workLog!(id(1))} />);
      const rows = [...container.querySelectorAll('[data-work-log]')];
      expect(rows.map(row => row.querySelector('.ui-list-row-title')!.textContent!.startsWith('Notes · Q'))).toEqual([true, true]);
      expect(rows[0]!.textContent).not.toContain('Two.');
      await act(async () => rows[0]!.querySelector<HTMLButtonElement>('.lab-detail-row-main')!.click());
      expect(rows[0]!.textContent).toContain('Two.');
    });

    it('offers the standing bots to mention, and asks through the call the page gave', async () => {
      const asked: unknown[] = [];
      const directory = taskDirectory([], () => {}, async () => {}, groups, undefined, async (source, bot, text) => { asked.push([source.nativeSessionId, bot.botId, text]); });
      expect(directory.bots!()).toEqual([{ botId: id(1), name: 'Reviewer' }, { botId: id(2), name: 'Tracker' }]);
      await directory.ask!({ hostId: 'mac', providerId: 'claude', nativeSessionId: 'x', title: 'X' }, { botId: id(1), name: 'Reviewer' }, 'Hello?');
      expect(asked).toEqual([['x', id(1), 'Hello?']]);
      expect(taskDirectory([], () => {}).ask).toBeUndefined();
    });

    it('shows a bot\'s open answer sessions in its details', async () => {
      const directory = taskDirectory(teams, () => {}, async () => {}, groups);
      const { AnsweringList } = await import('../../conversation/assistant/AnsweringList.js');
      const container = await render(<AnsweringList sessions={directory.answering!(id(1))} />);
      expect([...container.querySelectorAll('li')].map(item => [item.querySelector('.ui-list-row-title')?.textContent, item.querySelector('.ui-list-row-subtitle')?.textContent?.replace(/ · last .*/, '')]))
        .toEqual([['Conversation z', '1 asked'], ['Conversation x', '2 asked']]);
    });
  });

  it('lists the sides asked from a conversation once they have reported, oldest first, and quotes an answer to bring it back', () => {
    const result = (text: string, at: number) => ({ outcome: 'finished' as const, text, at });
    const directory = taskTeam && taskDirectory([taskTeam('s2', { startedBy: 'person', state: 'idle', result: result('Second.\nMore.', 9) }), taskTeam('s1', { startedBy: 'person', state: 'idle', result: result('First.', 4) }),
      taskTeam('working', { startedBy: 'person' }), taskTeam('bot', { state: 'idle', result: result('Not a side.', 3) }), taskTeam('elsewhere', { startedBy: 'person', state: 'idle', result: result('Other chat.', 1) }, { owner: 'other' })], vi.fn());
    const cards = directory.sides!({ providerId: 'claude', nativeSessionId: 'main' });
    expect(cards.map(card => [card.taskId, card.at])).toEqual([['s1', 4], ['s2', 9]]);
    expect(bringBackText(cards[1]!, translator('en'))).toBe('From the side "Task s2":\n\n> Second.\n> More.');
  });

  describe('the pages of bots and the primary bot', () => {
    const id = (n: number) => 'b_' + String(n).repeat(32);
    const groups = [{ window: { id: 'g', title: 'g', revision: 1, views: [] }, bots: { rank: 'm', members: { v1: { botId: id(1), name: 'Chief', primary: true }, v2: { botId: id(2), name: 'Tracker', chief: id(1) }, v3: { botId: id(3), name: 'Scout' } } } }] as unknown as WindowGroup[];
    const page = (n: number, updatedAt: number, team?: true) => ({ pageId: `pg_${String(n).repeat(12)}`, title: `Page ${n}`, contents: `Body ${n}`, version: 1, updatedAt, ...(team ? { team } : {}) });
    const inbox = (bot: number, session: string, pages: ReturnType<typeof page>[]): Team => ({ ...taskTeam(`i${bot}`, {}), task: undefined, members: [{ ...taskTeam(`i${bot}`, {}).members[1]!, name: `Bot ${bot}`, nativeSessionId: session }], inbox: { botId: id(bot), pages } } as Team);
    const teams = [inbox(1, 'chief', [page(1, 5), page(2, 9, true)]), inbox(2, 'tracker', [page(3, 7, true), page(4, 8)]), inbox(3, 'scout', [page(5, 1, true)])];

    it('lists every page of a bot newest first with the bot that holds it', () => {
      const directory = taskDirectory(teams, () => {}, undefined, groups);
      expect(directory.pagesOf!(id(2)).map(page => [page.title, page.bot])).toEqual([['Page 4', 'Tracker'], ['Page 3', 'Tracker']]);
      expect(directory.pagesOf!(id(9))).toEqual([]);
    });

    it('shows the team page of a bot and of its staff as cards in the conversation of its main session, and no other bot\'s', () => {
      const directory = taskDirectory(teams, () => {}, undefined, groups);
      expect(directory.pages!({ providerId: 'claude', nativeSessionId: 'chief' }).map(page => [page.title, page.bot])).toEqual([['Page 2', 'Chief'], ['Page 3', 'Tracker']]);
      expect(directory.pages!({ providerId: 'claude', nativeSessionId: 'tracker' }).map(page => page.title)).toEqual(['Page 3']);
      expect(directory.pages!({ providerId: 'claude', nativeSessionId: 'nowhere' })).toEqual([]);
    });

    it('knows the primary bot and that only a bot reporting to the person can be primary, and changes it through the port', async () => {
      const marks: Array<[string, boolean]> = [];
      const directory = taskDirectory(teams, () => {}, undefined, groups, undefined, undefined, undefined, undefined, async (botId, primary) => { marks.push([botId, primary]); });
      expect([id(1), id(2), id(3)].map(botId => directory.primary!(botId))).toEqual([{ current: true, eligible: true }, { current: false, eligible: false }, { current: false, eligible: true }]);
      await directory.setPrimary!(id(3), true);
      expect(marks).toEqual([[id(3), true]]);
      expect(taskDirectory(teams, () => {}).setPrimary).toBeUndefined();
    });
  });
});

