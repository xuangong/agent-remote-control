import { act, useState } from 'react';
import { expect, it } from 'vitest';
import type { PresenceRecord } from '@orchardworks/agent-remote-protocol';
import { LocaleContext } from '@orchardworks/agent-client-web/react';
import { render } from '../../test/setup.js';
import { StatusLog, spanWords, type StatusLogChoice } from './StatusLog.js';
import { translator } from '@orchardworks/agent-client';

const click = (element: Element | null | undefined) => act(async () => { (element as HTMLElement).click(); });
const NOW = Date.now();
const record = (over: Partial<PresenceRecord> = {}): PresenceRecord => ({ botId: 'b_1', actions: [], history: [], ...over });
const choice = (read: () => PresenceRecord, act?: StatusLogChoice['act'], extra: Partial<StatusLogChoice> = {}): StatusLogChoice =>
  ({ read: async () => read(), act: act ?? (async () => read()), names: { host: 'Mac mini', provider: 'Claude' }, ...extra });

const failedOpen = record({
  current: { state: 'offline', since: NOW - 60_000, reason: 'open_failed', failure: 'native_unresponsive', abnormal: 'offline', incidentId: 'inc-abc12345' }, actions: ['retry'],
  history: [
    { at: NOW - 60_000, from: 'online', to: 'offline', reason: 'open_failed', failure: 'native_unresponsive', previousMs: 5 * 60_000, abnormal: 'offline', incidentId: 'inc-abc12345', repeats: 3, hostId: 'h1' },
    { at: NOW - 400_000, from: 'dormant', to: 'online', previousMs: 90_000 },
    { at: NOW - 600_000, to: 'dormant' },
  ],
});

it('shows the current state with its cause, then the recent changes newest first, the abnormal one marked and linked to its incident', async () => {
  const opened: Array<[string, string | undefined]> = [];
  const container = await render(<StatusLog log={choice(() => failedOpen, undefined, { openIncident: (id, host) => { opened.push([id, host]); } })} />);
  await act(async () => {});
  expect(container.querySelector('.lab-status-now-line')?.textContent).toContain('Offline');
  expect(container.querySelector('.lab-status-now-line')?.textContent).toContain('Could not open: the command line did not answer');
  // The history is closed until asked for, and says how many changes it holds.
  expect(container.querySelector('.lab-status-step')).toBeNull();
  const toggle = [...container.querySelectorAll('button')].find(button => button.textContent === 'View status history (3)')!;
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  await click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(toggle.textContent).toBe('Hide status history');
  const steps = [...container.querySelectorAll('.lab-status-step')];
  expect(steps.map(step => step.querySelector('strong')?.textContent)).toEqual(['Online to Offline', 'Dormant to Online', 'First seen as Dormant']);
  expect(steps[0]!.getAttribute('data-abnormal')).toBe('offline');
  expect(steps[0]!.textContent).toContain('Unreachable · Happened 3 times');
  expect(steps[0]!.textContent).toContain('after 5 min as Online');
  expect(steps[1]!.hasAttribute('data-abnormal')).toBe(false);
  await click(steps[0]!.querySelector('.lab-status-incident'));
  expect(opened).toEqual([['inc-abc12345', 'h1']]);
  expect(steps[1]!.querySelector('.lab-status-incident')).toBeNull();
});

it('words the record in Chinese', async () => {
  const container = await render(<LocaleContext.Provider value="zh"><StatusLog log={choice(() => failedOpen)} /></LocaleContext.Provider>);
  await act(async () => {});
  expect(container.querySelector('.lab-status-now-line')?.textContent).toContain('打开失败：本机命令行没有响应');
  await click([...container.querySelectorAll('button')].find(button => button.textContent === '查看状态记录（3）'));
  expect(container.querySelector('.lab-status-step strong')?.textContent).toBe('在线转为离线');
  expect(container.querySelector('.lab-status-step')?.textContent).toContain('此前在线了 5 分钟');
  expect(container.querySelector('.lab-status-incident')?.textContent).toBe('查看事件记录');
});

it.each([
  ['dormant', 'prepare', 'Prepare now', '现在准备'], ['offline', 'retry', 'Retry', '重试'], ['online', 'release', 'Let it sleep', '让它休眠'],
] as const)('offers %s its own action, sends it, and shows the record that comes back', async (state, action, english, chinese) => {
  const calls: string[] = [];
  const before = record({ current: { state, since: NOW }, actions: [action] }), after = record({ current: { state: 'online', since: NOW }, actions: ['release'] });
  const container = await render(<StatusLog log={choice(() => before, async next => { calls.push(next); return after; })} />);
  await act(async () => {});
  const button = container.querySelector<HTMLElement>(`[data-presence-action="${action}"]`)!;
  expect(button.textContent).toBe(english);
  await click(button);
  expect(calls).toEqual([action]);
  expect(container.querySelector('[data-presence-action="release"]')).not.toBeNull();
  const cn = await render(<LocaleContext.Provider value="zh"><StatusLog log={choice(() => before)} /></LocaleContext.Provider>);
  await act(async () => {});
  expect(cn.querySelector(`[data-presence-action="${action}"]`)?.textContent).toBe(chinese);
});

it('shows an action as pending while it is sent, and a refusal in words, leaving the record as it was', async () => {
  let refuse!: (error: Error) => void;
  const container = await render(<StatusLog log={choice(() => record({ current: { state: 'dormant', since: NOW }, actions: ['prepare'] }), () => new Promise((_resolve, reject) => { refuse = reject; }))} />);
  await act(async () => {});
  await click(container.querySelector('[data-presence-action="prepare"]'));
  expect(container.querySelector<HTMLButtonElement>('[data-presence-action="prepare"]')?.textContent).toBe('Working on it…');
  expect(container.querySelector<HTMLButtonElement>('[data-presence-action="prepare"]')?.disabled).toBe(true);
  await act(async () => { refuse(new Error('The computer is offline.')); });
  expect(container.querySelector('[role="alert"], .orchard-notice')?.textContent).toContain('That did not work: The computer is offline.');
  expect(container.querySelector('[data-presence-action="prepare"]')?.textContent).toBe('Prepare now');
});

it('says the log is unavailable when it cannot be read, and offers no history to view when none was recorded', async () => {
  const broken = await render(<StatusLog log={{ read: async () => { throw new Error('x'); }, act: async () => record(), names: {} }} />);
  await act(async () => {});
  expect(broken.textContent).toContain('The status log is unavailable.');
  const empty = await render(<StatusLog log={choice(() => record({ current: { state: 'online', since: NOW } }))} />);
  await act(async () => {});
  expect(empty.querySelector('.lab-status-history-toggle')).toBeNull();
  expect(empty.querySelector('.lab-status-now-line')?.textContent).toContain('Online');
});

it('words spans in seconds, minutes, hours and days', () => {
  const t = translator('en');
  expect([5_000, 5 * 60_000, 3 * 3_600_000, 3 * 86_400_000].map(ms => spanWords(ms, t))).toEqual(['5 s', '5 min', '3 h', '3 d']);
});

it('leaves the last known state to the card while the connection is down, offers no action, and is live again when it is back', async () => {
  const { DeviceLinkContext } = await import('../../kernel/device-link.js');
  const online = record({ current: { state: 'online', since: NOW }, actions: ['release'] });
  const link = (connection?: { state: 'waiting_network' | 'connecting'; lastLiveAt: number; now: number }) => ({ claim: () => () => {}, claimTitle: () => () => {}, ...(connection ? { connection } : {}) });
  const view = (connection?: Parameters<typeof link>[0]) => <DeviceLinkContext.Provider value={link(connection)}><StatusLog log={choice(() => online)} /></DeviceLinkContext.Provider>;
  const container = await render(view({ state: 'waiting_network', lastLiveAt: NOW - 120_000, now: NOW }));
  await act(async () => {});
  const line = container.querySelector('.lab-status-now-line')!;
  // The card above says "Last known: Online, 2 min ago" once; the log keeps its time and no second state.
  expect(line.querySelector('.lab-status-chip')).toBeNull();
  expect(line.textContent).not.toContain('Last known');
  expect(line.querySelector('.lab-status-since')).not.toBeNull();
  expect(line.getAttribute('data-connection')).toBe('waiting_network');
  const release = container.querySelector<HTMLButtonElement>('[data-presence-action="release"]')!;
  expect(release.disabled).toBe(true);
  expect(release.title).toBe('Waiting for network…');
  const cn = await render(<LocaleContext.Provider value="zh">{view({ state: 'connecting', lastLiveAt: NOW, now: NOW })}</LocaleContext.Provider>);
  await act(async () => {});
  expect(cn.querySelector('.lab-status-now-line .lab-status-chip')).toBeNull();
  expect(cn.querySelector<HTMLButtonElement>('[data-presence-action="release"]')?.title).toBe('连接中…');
  const back = await render(view());
  await act(async () => {});
  expect(back.querySelector('.lab-status-now-line strong')?.textContent).toBe('Online');
  expect(back.querySelector('.lab-status-now-line')?.hasAttribute('data-connection')).toBe(false);
  expect(back.querySelector<HTMLButtonElement>('[data-presence-action="release"]')?.disabled).toBe(false);
});

it('reads the record again when the Relay\'s own reading changes, though the page said the change first (bot-presence P20)', async () => {
  const relay = { state: 'dormant' };
  const read = () => relay.state === 'dormant' ? record({ current: { state: 'dormant', since: NOW }, actions: ['prepare'] }) : record({ current: { state: 'online', since: NOW }, actions: ['release'] });
  // The page's open wakes the bot: it is online on the page before the Relay records it.
  const online = { presence: { state: 'online' as const, asleep: false }, label: 'Online', title: 'Online', picture: { state: 'online' as const, label: 'Online' } };
  const log: StatusLogChoice = choice(() => read(), undefined, { reported: '["idle",false]' });
  let report!: (reported: string) => void;
  function Shown() { const [reported, setReported] = useState(log.reported!); report = setReported; (log as { reported?: string }).reported = reported; return <StatusLog log={log} presence={online} />; }
  const container = await render(<Shown />);
  await act(async () => {});
  expect(container.querySelector('[data-presence-action="prepare"]')).not.toBeNull();
  // The Host reports the runtime resident: the page's presence is still Online, and the log now offers to let it sleep.
  relay.state = 'online';
  await act(async () => { report('["idle",true]'); });
  await act(async () => {});
  expect(container.querySelector('[data-presence-action="release"]')).not.toBeNull();
});
