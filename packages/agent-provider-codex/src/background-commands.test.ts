import { expect, it, vi } from 'vitest';
import { BackgroundCommands, openCodexThread } from './background-commands.js';
import { CodexAppServerRpcError } from './app-server-transport.js';

const terminal = { itemId: 'cmd', processId: '101', command: 'sleep 10' };
const started = { type: 'commandExecution', source: 'unifiedExecStartup', id: terminal.itemId, processId: terminal.processId, startedAtMs: 1000 };
const done = { ...started, status: 'completed', exitCode: 0, completedAtMs: 11000, aggregatedOutput: 'private' };
const output = { type: 'function_call_output', call_id: 'cmd', output: 'private' };
function setup(list: (cursor?: string) => Promise<unknown> = async () => ({ data: [terminal] })) {
  const changed = vi.fn();
  const tasks = new BackgroundCommands(list, changed, () => 5000);
  const send = (method: string, item: unknown, turnId = 'original') => tasks.observe(method, { turnId, item });
  return { tasks, changed, send };
}

it('matches only returned startup calls in a live list and ignores foreground work, stdin, output and duplicate exits', async () => {
  const { tasks, send, changed } = setup(async () => ({ data: [terminal, { ...terminal, itemId: 'other' }] }));
  send('item/started', started);
  send('item/started', { ...started, id: 'other' });
  send('rawResponseItem/completed', output, 'foreign');
  send('rawResponseItem/completed', { ...output, call_id: 'stdin' });
  await Promise.resolve();
  expect(tasks.tasks()).toEqual([]);
  send('rawResponseItem/completed', output);
  await Promise.resolve();
  expect(tasks.tasks()).toEqual([{ id: expect.any(String), title: 'sleep 10', kind: 'command', status: 'running', startedAt: new Date(1000).toISOString() }]);
  send('item/completed', { ...done, source: 'unifiedExecStdin' }, 'next');
  send('item/completed', { ...done, processId: '102' });
  expect(tasks.count).toBe(1);
  send('item/completed', done);
  send('item/completed', done);
  expect(tasks.tasks()).toMatchObject([{ status: 'completed', endedAt: new Date(11000).toISOString() }]);
  expect(JSON.stringify(tasks.tasks())).not.toContain('private');
  expect(changed).toHaveBeenCalledTimes(2);
});

it('recovers a known terminal while busy, discovers the rest at idle and forgets missing terminals without claiming success', async () => {
  let data = [terminal];
  const { tasks, send } = setup(async () => ({ data }));
  send('item/started', started);
  await send('turn/completed', {});
  const original = tasks.tasks();
  data.push({ ...terminal, itemId: 'foreground' });
  await tasks.restore([], false);
  expect(tasks.tasks()).toEqual(original);
  await send('turn/completed', {});
  expect(tasks.count).toBe(2);
  data = [];
  await tasks.restore([{ ...done, exitCode: -1, status: 'failed' }], true);
  expect(tasks.tasks()).toMatchObject([{ status: 'stopped' }]);
  expect(tasks.busy).toBe(false);
});

it('does not resurrect a terminal after an exit overtakes a paged read', async () => {
  const { tasks, send } = setup(async cursor => cursor ? { data: [] } : { data: [terminal], nextCursor: 'next' });
  const restoring = tasks.restore([], true);
  await Promise.resolve();
  send('item/completed', done);
  await restoring;
  expect(tasks.tasks()).toEqual([]);
});

it('limits public tasks and command text, keeping running tasks first', async () => {
  const { tasks, send } = setup(async cursor => cursor ? { data: Array.from({ length: 50 }, (_, i) => ({ ...terminal, itemId: String(i), command: 'x'.repeat(1200) })) }
    : { data: [terminal], nextCursor: 'next' });
  await tasks.restore([], true);
  send('item/completed', done);
  expect(tasks.tasks()).toHaveLength(50);
  expect(tasks.tasks().every(task => task.status === 'running' && task.title.length === 1000)).toBe(true);
});

it('falls back only after an explicit parameter rejection and stops listing on an unsupported daemon', async () => {
  const request = vi.fn().mockRejectedValueOnce(new CodexAppServerRpcError('unknown field experimentalRawEvents', -32602, null)).mockResolvedValue({});
  await openCodexThread({ request }, 'thread/start', { cwd: '/here' });
  expect(request).toHaveBeenLastCalledWith('thread/start', { cwd: '/here' });
  const list = vi.fn().mockRejectedValue(new CodexAppServerRpcError('unknown method', -32601, null));
  const { tasks, send } = setup(list);
  await tasks.restore([], true);
  send('item/started', started);
  await send('turn/completed', {});
  expect(list).toHaveBeenCalledTimes(1);
  expect(tasks.tasks()).toEqual([]);
});

it('does not probe an unavailable list again on shared resume or later turns, but rechecks on a new transport', async () => {
  const list = vi.fn()
    .mockRejectedValueOnce(new CodexAppServerRpcError('Invalid request: unknown variant `thread/backgroundTerminals/list`, expected one of `initialize`', -32600, null))
    .mockResolvedValue({ data: [terminal] });
  const { tasks, send } = setup(list);
  expect(await tasks.hasLoadedTerminals()).toBe(false);
  await tasks.restore([], true);
  send('item/started', started);
  send('rawResponseItem/completed', output);
  await send('turn/completed', {});
  expect(tasks.tasks()).toEqual([]);
  expect(list).toHaveBeenCalledTimes(1);
  tasks.invalidate();
  await tasks.restore([], true);
  expect(tasks.tasks()).toMatchObject([{ status: 'running', title: terminal.command }]);
});

it('does not confuse a thread that has not loaded with a missing terminal method', async () => {
  const list = vi.fn().mockRejectedValueOnce(new CodexAppServerRpcError('thread not found: thread', -32600, null))
    .mockResolvedValue({ data: [terminal] });
  const { tasks } = setup(list);
  expect(await tasks.hasLoadedTerminals()).toBe(false);
  await tasks.restore([], true);
  expect(tasks.count).toBe(1);
});

it('retries an unsupported raw events parameter once, without dropping required settings or replaying ambiguous failures', async () => {
  const params = { cwd: '/here', sandbox: 'read-only', config: { 'features.shell_tool': false } };
  const request = vi.fn().mockRejectedValueOnce(new CodexAppServerRpcError('thread/start.experimentalRawEvents requires experimentalApi capability', -32600, null))
    .mockResolvedValueOnce({ thread: { id: 'legacy' } });
  await expect(openCodexThread({ request }, 'thread/start', params)).resolves.toMatchObject({ thread: { id: 'legacy' } });
  expect(request.mock.calls).toEqual([['thread/start', { ...params, experimentalRawEvents: true }], ['thread/start', params]]);
  request.mockRejectedValueOnce(new CodexAppServerRpcError('unexpected error after experimentalRawEvents', -32600, null));
  await expect(openCodexThread({ request }, 'thread/start', params)).rejects.toThrow('unexpected error');
  expect(request).toHaveBeenCalledTimes(3);
});
