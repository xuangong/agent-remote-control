// Real stub Claude CLIs behind the real Claude provider and the managed directory, with the real resident budget, reconciler and process-group end:
// eight sessions under a cap of three give back their idle processes down to the cap while a working one survives, a one-shot run leaves no
// process once its answer is in, and an untracked child carrying this run's launch marker is reconciled.
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { ClaudeAgentProvider } from '@orchardworks/agent-provider-claude';
import type { AgentSession } from '@orchardworks/agent-provider-sdk';
import { formatLaunchMarker, NATIVE_LAUNCH_VARIABLE } from './native-processes/launch-marker.js';
import { machineNativeProcesses } from './native-processes/platform.js';
import { createNativeReconciler } from './native-processes/reconciler.js';
import { createNativeProcessRegistry } from './native-processes/registry.js';
import { GIB } from './session-core/resident-budget.js';
import { createResidentKeeper } from './session-core/resident-keeper.js';
import { createManagedStdioDirectory } from './stdio-directory.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** A CLI that answers the SDK's control requests and each user message with `pong`, except one that says `hold`, whose turn never ends. */
const stub = (log: string) => `#!${process.execPath}
const {appendFileSync}=require('node:fs');
appendFileSync(${JSON.stringify(log)},JSON.stringify({start:process.argv.slice(2),pid:process.pid})+'\\n');
const send=message=>process.stdout.write(JSON.stringify(message)+'\\n');
let buffer='';process.stdin.on('data',chunk=>{buffer+=chunk;let at;while((at=buffer.indexOf('\\n'))>=0){const line=buffer.slice(0,at);buffer=buffer.slice(at+1);
 let message;try{message=JSON.parse(line);}catch{continue;}
 if(message.type==='control_request')send({type:'control_response',response:{subtype:'success',request_id:message.request_id,response:{commands:[],agents:[],models:[],output_style:'default',available_output_styles:[],account:{}}}});
 if(message.type==='user'){if(JSON.stringify(message.message.content).includes('hold'))continue;
  send({type:'assistant',uuid:message.uuid+'-a',session_id:message.session_id,message:{id:'m-'+message.uuid,role:'assistant',content:[{type:'text',text:'pong'}],usage:{}}});
  send({type:'result',subtype:'success',uuid:message.uuid+'-r',session_id:message.session_id,user_message_uuid:message.uuid,is_error:false,result:'pong',usage:{},modelUsage:{},queued_turn_count:0});}}});
`;

async function stubDirectory() {
  const home = await mkdtemp(join(tmpdir(), 'arc-native-lifecycle-'));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  const log = join(home, 'cli.log'), executable = join(home, 'claude-stub.js');
  await writeFile(executable, stub(log)); await chmod(executable, 0o755); await writeFile(log, '');
  const catalog = { list: async () => [], info: async (sessionId: string) => ({ sessionId, summary: 'Stub', lastModified: Date.now(), cwd: home }), messages: async () => [] };
  const provider = new ClaudeAgentProvider({ executable, env: { CLAUDE_CONFIG_DIR: join(home, 'profile') }, requestTimeoutMs: 8000, catalog: catalog as never });
  const directory = createManagedStdioDirectory('claude', 'Claude', provider, [], { root: join(home, 'state'), terminateAfterMs: 2000, terminateGraceMs: 1000 });
  cleanup.push(async () => { await directory.close?.().catch(() => undefined); });
  const pidOf = async (id: string) => (await directory.incidentFacts!(id)).nativeProcess?.pid;
  return { home, log, directory, pidOf };
}

it.skipIf(process.platform === 'win32')('gives back idle runtimes down to the cap, least recently used first, and keeps a working one', async () => {
  const { directory, pidOf } = await stubDirectory();
  const sessions = new Map<string, AgentSession>(), pids = new Map<string, number>(), usedAt = new Map<string, number>();
  for (let index = 0; index < 8; index++) {
    const id = await directory.create({ cwd: tmpdir() } as never);
    const session = await directory.open(id);
    await session.sendMessage(index === 0 ? 'hold this turn' : `ask ${index}`);
    if (index > 0) await expect.poll(async () => (await session.runtimeInfo()).status, { timeout: 8000 }).toBe('idle');
    sessions.set(id, session); pids.set(id, (await pidOf(id))!); usedAt.set(id, index);
  }
  const [working] = [...sessions.keys()];
  await expect.poll(async () => (await sessions.get(working!)!.runtimeInfo()).status, { timeout: 8000 }).toBe('running');
  const registry = createNativeProcessRegistry();
  const resident = new Set(sessions.keys());
  const keeper = createResidentKeeper({
    usable: () => true, configuredCap: () => 3, memory: async () => ({ total: 16 * GIB, available: 8 * GIB }), schedule: () => () => {},
    runtimes: () => [...resident].map(id => ({ key: id, busy: id === working, lastUsedAt: usedAt.get(id)! })),
    release: async (id, reason) => { await sessions.get(id)!.dispose(); resident.delete(id); registry.countRelease(reason); },
  });
  await keeper.pass();
  expect(keeper.view()).toMatchObject({ cap: 3, resident: 8 });
  expect([...resident]).toEqual([working, ...[...sessions.keys()].slice(-2)]);
  expect(registry.releases().budget).toBe(5);
  for (const [id, pid] of pids) expect([id, alive(pid)]).toEqual([id, resident.has(id)]);
}, 60_000);

it.skipIf(process.platform === 'win32')('leaves no process of a one-shot run once its answer is in', async () => {
  const { directory, pidOf } = await stubDirectory();
  const id = await directory.create({ cwd: tmpdir() } as never);
  const session = await directory.open(id);
  await session.sendMessage('Signals: item 1 is stale.');
  await expect.poll(async () => (await session.runtimeInfo()).status, { timeout: 8000 }).toBe('idle');
  const pid = (await pidOf(id))!;
  expect(alive(pid)).toBe(true);
  // The Host ends a finished task seat's runtime at once (`team.ts`); the runtime's process goes with it.
  await session.dispose();
  await expect.poll(() => alive(pid), { timeout: 5000 }).toBe(false);
}, 30_000);

it.skipIf(process.platform === 'win32')('ends an untracked child that carries this run\'s launch marker, and leaves a child without one', async () => {
  const marker = { controller: 'aaaaaaaaaaaa', launch: `${process.pid}.test` };
  const start = (env: NodeJS.ProcessEnv) => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { env: { ...process.env, ...env }, detached: true, stdio: 'ignore' });
    cleanup.push(async () => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* Gone. */ } });
    return child.pid!;
  };
  const untracked = start({ [NATIVE_LAUNCH_VARIABLE]: formatLaunchMarker(marker) });
  const unmarked = start({});
  const registered = start({ [NATIVE_LAUNCH_VARIABLE]: formatLaunchMarker(marker) });
  const registry = createNativeProcessRegistry();
  registry.register({ pid: registered, kind: 'session', purpose: 'claude session', startedAt: Date.now() });
  const logged: string[] = [];
  const machine = machineNativeProcesses(marker, line => { logged.push(line); });
  const reconciler = createNativeReconciler({ ...machine, registry, now: () => Date.now() + 60_000, graceMs: 0, schedule: () => () => {}, diagnostic: event => { logged.push(JSON.stringify(event)); } });
  await expect.poll(async () => (await machine.markers([untracked])).get(untracked), { timeout: 5000 }).toBe(formatLaunchMarker(marker));
  await reconciler.pass();
  expect(alive(untracked)).toBe(false);
  expect([alive(unmarked), alive(registered)]).toEqual([true, true]);
  expect(reconciler.counts()).toMatchObject({ untracked: 1 });
  expect(registry.releases().reconciled).toBe(1);
  expect(logged.some(line => line.includes('"native_process_reconciled"') && line.includes(String(untracked)))).toBe(true);
  // A stop ends every child of this run that carries its marker, registered or not, and nothing else.
  expect(await reconciler.endChildren()).toBe(1);
  expect([alive(registered), alive(unmarked)]).toEqual([false, true]);
}, 30_000);
