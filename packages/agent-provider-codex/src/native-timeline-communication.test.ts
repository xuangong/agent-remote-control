import { mkdtemp, rm, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProviderObservation } from '@orchardworks/agent-provider-sdk';

import { CodexCommunicationHistory } from './communication-history.js';
import { projectCodexThreadHistory } from './history.js';
import { CodexAppServerProvider } from './provider.js';
import { createScriptedAppServer } from './test-utils/scripted-app-server.js';

const THREAD = 'root';
const directories: string[] = [];
afterEach(async () => { for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true }); });

const row = (type: string, payload: unknown, time: number) => JSON.stringify({ type, payload, timestamp: new Date(time).toISOString() }) + '\n';
const startOf = (n: number) => 100_000 * n;
const header = row('session_meta', { id: THREAD, agent_path: '/root' }, 1);
/** The rollout lines of turn n: its start, a command that completed, and a message to a helper. */
const turnLines = (n: number, text = `Task ${n}`) => row('turn_context', { turn_id: `t${n}` }, startOf(n))
  + row('event_msg', { type: 'item_completed', thread_id: THREAD, turn_id: `t${n}`, item: { type: 'CommandExecution', id: `c${n}` } }, startOf(n) + 10)
  + row('response_item', { type: 'agent_message', id: `msg${n}`, author: '/root', recipient: '/root/helper', content: [{ type: 'input_text', text }],
    internal_chat_message_metadata_passthrough: { turn_id: `t${n}` } }, startOf(n) + 20);
const turn = (n: number, status = 'completed') => ({ id: `t${n}`, status, startedAt: startOf(n) / 1000, completedAt: startOf(n) / 1000 + 1, items: [
  { type: 'userMessage', id: `u${n}`, content: [{ type: 'text', text: `Question ${n}` }], startedAtMs: 1 },
  { type: 'commandExecution', id: `c${n}`, command: 'pwd', cwd: '/workspace', status: 'completed', aggregatedOutput: '/workspace\n', exitCode: 0, startedAtMs: 2 },
] });

async function thread(count: number) {
  const directory = await mkdtemp(join(tmpdir(), 'arc-codex-follow-')); directories.push(directory);
  const path = join(directory, 'rollout.jsonl');
  await writeFile(path, header + Array.from({ length: count }, (_, index) => turnLines(index + 1)).join(''));
  const native = { turns: Array.from({ length: count }, (_, index) => turn(index + 1)) };
  const requests: string[] = [];
  let spawned = 0;
  const provider = new CodexAppServerProvider({ followIdleMs: 40, spawn: () => {
    spawned++;
    const scripted = createScriptedAppServer({
      'initialize': () => ({ userAgent: 'codex' }),
      'thread/read': () => ({ thread: { id: THREAD, status: { type: 'idle' }, cwd: '/workspace', path, agentPath: '/root' } }),
      'thread/turns/list': value => {
        const params = value as { limit: number; cursor?: string; sortDirection?: string; itemsView?: string };
        const ordered = params.sortDirection === 'asc' ? [...native.turns] : [...native.turns].reverse();
        const offset = Number(params.cursor ?? 0);
        return { data: ordered.slice(offset, offset + params.limit).map(entry => params.itemsView === 'notLoaded' ? { ...entry, items: [] } : entry), nextCursor: offset + params.limit < ordered.length ? String(offset + params.limit) : null };
      },
    });
    const push = scripted.requests.push.bind(scripted.requests);
    scripted.requests.push = (...items) => { requests.push(...items.map(item => item.method)); return push(...items); };
    return scripted.child;
  } });
  return { path, native, provider, requests, spawned: () => spawned };
}

const withoutTime = (observations: ProviderObservation[]) => observations.map(({ occurredAt: _occurredAt, ...rest }) => rest);
const stateOf = (cursor: string) => JSON.parse(Buffer.from(cursor, 'base64url').toString()) as { t: string | null; k?: number };
const communications = (observations: ProviderObservation[]) => observations.filter(({ event }) => event.type === 'timeline' && event.item.type === 'agent_communication');

describe('the Codex follow scans a rollout from where its cursor says', () => {
  it('gives the communication of the new turns as a whole-file supplement does, scanning only their bytes', async () => {
    const { path, native, provider } = await thread(4);
    const { cursor } = await provider.followNativeTimeline(THREAD);
    const size = stateOf(cursor).k!;
    for (const n of [5, 6, 7]) { native.turns.push(turn(n)); await appendFile(path, turnLines(n)); }
    const followed = await provider.followNativeTimeline(THREAD, { cursor });
    const snapshot = { thread: { id: THREAD, path, agentPath: '/root', turns: native.turns.slice(4) } };
    const expected = await new CodexCommunicationHistory(async () => ({ thread: snapshot.thread })).supplement(snapshot, projectCodexThreadHistory(snapshot, THREAD));
    expect(communications(followed.observations)).toHaveLength(3);
    expect(withoutTime(followed.observations)).toEqual(withoutTime(expected));
    // The next scan begins at the end of what was read: nothing more is written.
    expect(stateOf(followed.cursor).k).toBeGreaterThan(size);
  });

  it('never scans a rollout byte before its cursor: a record planted there is not read', async () => {
    const { path, native, provider } = await thread(3);
    const { cursor } = await provider.followNativeTimeline(THREAD);
    // A message of the coming turn written before the cursor's byte would be read by a scan from the start of the file.
    await writeFile(path, header + turnLines(1) + turnLines(2, 'planted') .replace('t2', 't4') + turnLines(3));
    const planted = Buffer.byteLength(header + turnLines(1) + turnLines(2) + turnLines(3));
    expect(stateOf(cursor).k).toBe(planted);
    await writeFile(path, header + turnLines(1) + turnLines(2).replaceAll('t2', 't4').replace('Task 2', 'Planted') + turnLines(3));
    native.turns.push(turn(4)); await appendFile(path, turnLines(4, 'Fresh'));
    const followed = await provider.followNativeTimeline(THREAD, { cursor });
    const texts = communications(followed.observations).map(({ event }) => event.type === 'timeline' && event.item.type === 'agent_communication' ? event.item.text : '');
    expect(texts).toEqual(['Fresh']);
  });

  it('starts at the end of the rollout, or where a running turn began, and stops its scan at the next turn', async () => {
    const quiet = await thread(3);
    expect(stateOf((await quiet.provider.followNativeTimeline(THREAD)).cursor).k).toBe(Buffer.byteLength(header + turnLines(1) + turnLines(2) + turnLines(3)));
    const running = await thread(2);
    running.native.turns.push(turn(3, 'inProgress'));
    await appendFile(running.path, turnLines(3));
    const start = await running.provider.followNativeTimeline(THREAD);
    // The scan begins at or before where the running turn began (a rollout of this size is searched whole), never after it.
    expect(stateOf(start.cursor).t).toBe('t2');
    expect(stateOf(start.cursor).k!).toBeLessThanOrEqual(Buffer.byteLength(header + turnLines(1) + turnLines(2)));
    // The running turn ends: it is given with its communication, and the scan begins at the turn after it.
    running.native.turns[2] = turn(3);
    await appendFile(running.path, turnLines(4));
    const done = await running.provider.followNativeTimeline(THREAD, { cursor: start.cursor });
    expect(communications(done.observations)).toHaveLength(1);
    expect(stateOf(done.cursor).k).toBe(Buffer.byteLength(header + turnLines(1) + turnLines(2) + turnLines(3)));
  });

  it('reads no rollout at all when no turn is new', async () => {
    const { path, provider } = await thread(3);
    const { cursor } = await provider.followNativeTimeline(THREAD);
    await rm(path);
    const idle = await provider.followNativeTimeline(THREAD, { cursor });
    expect(idle).toEqual({ observations: [], cursor });
  });

  it('follows a thread from its first turn, scanning each page of turns once', async () => {
    const { native, provider } = await thread(23);
    let answer = await provider.followNativeTimeline(THREAD, { fromStart: true });
    const observations = [...answer.observations];
    const offsets = [stateOf(answer.cursor).k!];
    while (answer.more) { answer = await provider.followNativeTimeline(THREAD, { cursor: answer.cursor }); observations.push(...answer.observations); offsets.push(stateOf(answer.cursor).k!); }
    expect(communications(observations)).toHaveLength(23);
    expect(offsets).toEqual([...offsets].sort((a, b) => a - b));
    expect(native.turns).toHaveLength(23);
  });
});

describe('the Codex follows share one connection', () => {
  it('connects once for many follows, and again only after the connection was idle', async () => {
    const { native, provider, requests, spawned } = await thread(2);
    let { cursor } = await provider.followNativeTimeline(THREAD);
    for (let n = 0; n < 12; n++) cursor = (await provider.followNativeTimeline(THREAD, { cursor })).cursor;
    await Promise.all([provider.followNativeTimeline(THREAD, { cursor }), provider.followNativeTimeline(THREAD, { cursor }), provider.followNativeTimeline(THREAD, { cursor })]);
    expect(spawned()).toBe(1);
    expect(requests.filter(method => method === 'initialize')).toHaveLength(1);
    // A follow with nothing new is a request or two, not a process.
    const before = requests.length;
    await provider.followNativeTimeline(THREAD, { cursor });
    expect(requests.length - before).toBeLessThanOrEqual(2);
    await new Promise(resolve => { setTimeout(resolve, 120); });
    native.turns.push(turn(3));
    await provider.followNativeTimeline(THREAD, { cursor });
    expect(spawned()).toBe(2);
  });

  it('makes a new connection after the old one died, and keeps one a server answered on', async () => {
    const children: Array<{ emit: (event: string, ...args: unknown[]) => boolean }> = [];
    const provider = new CodexAppServerProvider({ spawn: () => {
      const scripted = createScriptedAppServer({ 'initialize': () => ({}), 'thread/read': () => ({ thread: { id: THREAD } }), 'thread/turns/list': () => ({ data: [] }) });
      children.push(scripted.child as never);
      return scripted.child;
    } });
    await provider.followNativeTimeline(THREAD);
    await provider.followNativeTimeline(THREAD, { cursor: 'not-a-cursor' });
    expect(children).toHaveLength(1);
    children[0]!.emit('exit', 1, null);
    await expect(provider.followNativeTimeline(THREAD)).rejects.toThrow();
    await provider.followNativeTimeline(THREAD);
    expect(children).toHaveLength(2);
  });
});
