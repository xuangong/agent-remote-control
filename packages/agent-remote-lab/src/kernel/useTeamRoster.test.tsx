import { act, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Team } from '@orchardworks/agent-remote-protocol';
import { render, unmount } from '../test/setup.js';

const fixture = vi.hoisted(() => ({ lists: 0, teams: [] as unknown[], failure: '', hang: false }));
vi.mock('@orchardworks/agent-client', async importOriginal => ({ ...await importOriginal<typeof import('@orchardworks/agent-client')>(),
  RemoteTeamClient: class { async list() { fixture.lists++; if (fixture.hang) return new Promise(() => {}); if (fixture.failure) throw new Error(fixture.failure); return structuredClone(fixture.teams); } } }));
import { ROSTER_READ_DEADLINE_MS, TEAM_NUDGE_MS, useTeamRoster, useWatchTeamRoster } from './useTeamRoster.js';

const member = { hostId: 'mac', providerId: 'fixture', responsibility: '', creation: 'ready' as const, activity: 'idle' as const, summary: '', updatedAt: 1 };
const base = { operationId: 'op', revision: 1, source: { hostId: 'mac', providerId: 'fixture', nativeSessionId: 'main', title: 'Main' }, status: 'active' as const, messages: [], createdAt: 1, updatedAt: 1 };
const room = (state: 'open' | 'done'): Team => ({ ...base, id: 'room', title: 'Room', members: [{ ...member, id: 'a', role: 'requester', name: 'A', nativeSessionId: 'a' }, { ...member, id: 'b', role: 'requester', name: 'B', nativeSessionId: 'b' }],
  room: { name: 'Launch', topic: 'Plan', state, deadline: 1, turns: 0, seen: {}, passed: [], transcript: [] } });
const inbox: Team = { ...base, id: 'inbox', title: 'Bot', members: [{ ...member, id: 'bot', role: 'requester', name: 'Bot', nativeSessionId: 'bot' }], inbox: { botId: `b_${'0'.repeat(32)}` } };

const answers: Team = { ...base, id: 'answers', title: 'Answers', members: [{ ...member, id: 'ans', role: 'leader', name: 'Bot', nativeSessionId: 'answer-1' }],
  ask: { botId: `b_${'1'.repeat(32)}`, from: { hostId: 'mac', providerId: 'fixture', nativeSessionId: 'main', name: 'Main' }, lastAt: 1, entries: [{ id: 'e', text: 'Q?', at: 1 }] } };

let published: { teams: Team[]; tasks: Team[] } | undefined;
let nudge: (() => void) | undefined;
function Harness() {
  const [roster, setRoster] = useState<{ baseUrl: string; teams: Team[]; tasks: Team[] }>();
  const { loadError, refreshSoon } = useTeamRoster({ baseUrl: 'https://relay.test', enabled: true, teams: roster?.teams, tasks: roster?.tasks,
    publish: (baseUrl, teams, tasks) => { setRoster({ baseUrl, teams, tasks }); published = { teams, tasks }; } });
  nudge = refreshSoon;
  return <p role="status">{loadError}</p>;
}
afterEach(() => { fixture.lists = 0; fixture.teams = []; fixture.failure = ''; fixture.hang = false; published = undefined; vi.useRealTimers(); });

it('reads the roster and splits what the page shows in Chats from the tasks and bot inboxes boards come from', async () => {
  fixture.teams = [room('open'), inbox];
  const view = await render(<Harness />);
  await vi.waitFor(() => expect(published).toBeDefined());
  expect(published!.teams.map(team => team.id)).toEqual(['room']);
  expect(published!.tasks.map(team => team.id)).toEqual(['inbox']);
  await unmount(view);
});

it('keeps answer sessions with the tasks, never among the rooms', async () => {
  fixture.teams = [room('open'), answers];
  const view = await render(<Harness />);
  await vi.waitFor(() => expect(published).toBeDefined());
  expect(published!.teams.map(team => team.id)).toEqual(['room']);
  expect(published!.tasks.map(team => team.id)).toEqual(['answers']);
  await unmount(view);
});

it('reads the roster again soon after a bot\'s turn begins or ends, once for a burst, instead of at the next period', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  fixture.teams = [room('done')];
  const view = await render(<Harness />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  fixture.lists = 0;
  act(() => { nudge!(); nudge!(); nudge!(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(TEAM_NUDGE_MS - 1); });
  expect(fixture.lists).toBe(0);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(fixture.lists).toBe(1);
  act(() => { nudge!(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(TEAM_NUDGE_MS); });
  expect(fixture.lists).toBe(2);
  await unmount(view);
});

it('refreshes every 4 s while a room is open, and twice a minute otherwise', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  fixture.teams = [room('done')];
  const view = await render(<Harness />);
  const minute = async () => { fixture.lists = 0; await act(async () => { await vi.advanceTimersByTimeAsync(60_000); }); return fixture.lists; };
  expect(await minute()).toBe(2);
  fixture.teams = [room('open')];
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(await minute()).toBe(15);
  fixture.teams = [room('done')];
  await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
  expect(await minute()).toBe(2);
  await unmount(view);
});

it('refreshes every 4 s while a question asked of a bot has no answer, and twice a minute once it has one', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  fixture.teams = [answers];
  const view = await render(<Harness />);
  const minute = async () => { fixture.lists = 0; await act(async () => { await vi.advanceTimersByTimeAsync(60_000); }); return fixture.lists; };
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(await minute()).toBe(15);
  fixture.teams = [{ ...answers, ask: { ...answers.ask!, entries: [{ ...answers.ask!.entries[0]!, answer: { text: 'A.', at: 2 } }] } }];
  await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
  expect(await minute()).toBe(2);
  await unmount(view);
});

it('says when the Relay cannot be read and clears it with the next read', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  fixture.failure = 'Relay unavailable';
  const view = await render(<Harness />);
  await vi.waitFor(() => expect(view.textContent).toContain('Relay unavailable'));
  fixture.failure = ''; fixture.teams = [room('done')];
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(view.textContent).not.toContain('Relay unavailable');
  await unmount(view);
});

it('a read that never answers does not freeze the roster: it is given up at its deadline and the next refresh shows what the Relay holds now', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  const working = { ...answers, id: 'atlas' }, idle = { ...answers, id: 'atlas', updatedAt: 2 };
  fixture.teams = [working];
  const view = await render(<Harness />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(published!.tasks[0]!.updatedAt).toBe(1);
  // The next read hangs (a request the browser never settles); the Relay meanwhile moves on.
  fixture.hang = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  fixture.hang = false; fixture.teams = [idle];
  await act(async () => { await vi.advanceTimersByTimeAsync(ROSTER_READ_DEADLINE_MS + 30_000); });
  expect(published!.tasks[0]!.updatedAt).toBe(2);
  await unmount(view);
});

it('refreshes every 4 s while a bot\'s board is shown in its details, and twice a minute once it closes', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  fixture.teams = [room('done')];
  let show: (shown: boolean) => void = () => {};
  function BoardView() { const [shown, setShown] = useState(false); show = setShown; useWatchTeamRoster(shown); return null; }
  const view = await render(<><Harness /><BoardView /></>);
  const minute = async () => { fixture.lists = 0; await act(async () => { await vi.advanceTimersByTimeAsync(60_000); }); return fixture.lists; };
  expect(await minute()).toBe(2);
  await act(async () => show(true));
  expect(await minute()).toBe(15);
  await act(async () => show(false));
  expect(await minute()).toBe(2);
  await unmount(view);
});

it('with change signals reads the roster when it changed, even with a room open, and not on feed nudges or every few seconds (item 128)', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  const { noteListSignals, notifyListsChanged, resetListSignals } = await import('@orchardworks/agent-client');
  fixture.teams = [room('open')];
  const view = await render(<Harness />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  await act(async () => { noteListSignals(true); await vi.advanceTimersByTimeAsync(0); });
  fixture.lists = 0;
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(fixture.lists).toBe(0);
  act(() => { nudge!(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(TEAM_NUDGE_MS); });
  expect(fixture.lists).toBe(0);
  await act(async () => { notifyListsChanged(['teams']); await vi.advanceTimersByTimeAsync(0); });
  expect(fixture.lists).toBe(1);
  resetListSignals();
  await unmount(view);
});
