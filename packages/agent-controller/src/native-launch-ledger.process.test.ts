// The launch ledger on real processes (item 95): a run of the Controller opens a session whose stub Claude CLI starts a `nohup` gate and holds its
// turn; the run dies without stopping anything. The next run's first pass ends that CLI, alone, by the pid and start time the first run recorded,
// while the gate, which carries the CLI's environment and launch marker, and a foreign `claude` the owner runs keep running.
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { ClaudeAgentProvider } from '@orchardworks/agent-provider-claude';
import { formatLaunchMarker, NATIVE_LAUNCH_VARIABLE, type LaunchMarker } from './native-processes/launch-marker.js';
import { parseLedger } from './native-processes/launch-ledger.js';
import { machineNativeProcesses } from './native-processes/platform.js';
import { createNativeReconciler } from './native-processes/reconciler.js';
import { createNativeProcessRegistry } from './native-processes/registry.js';
import { createManagedStdioDirectory } from './stdio-directory.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const kill = (pid: number | undefined) => { if (pid) try { process.kill(pid, 'SIGKILL'); } catch { /* Already gone. */ } };

/** A CLI that answers the SDK's control requests; a message saying `gate` starts `nohup sleep` in the background and writes its pid, and the turn never ends. */
const stub = (gateFile: string) => `#!${process.execPath}
const {spawnSync}=require('node:child_process');
const send=message=>process.stdout.write(JSON.stringify(message)+'\\n');
let buffer='';process.stdin.on('data',chunk=>{buffer+=chunk;let at;while((at=buffer.indexOf('\\n'))>=0){const line=buffer.slice(0,at);buffer=buffer.slice(at+1);
 let message;try{message=JSON.parse(line);}catch{continue;}
 if(message.type==='control_request')send({type:'control_response',response:{subtype:'success',request_id:message.request_id,response:{commands:[],agents:[],models:[],output_style:'default',available_output_styles:[],account:{}}}});
 if(message.type==='user'&&JSON.stringify(message.message.content).includes('gate'))spawnSync('/bin/sh',['-c','nohup sleep 120 >/dev/null 2>&1 & echo $! > '+${JSON.stringify(gateFile)}]);}});
`;

const run = (launch: string): LaunchMarker => ({ controller: 'aaaaaaaaaaaa', launch });

it.skipIf(process.platform === 'win32')('ends the recorded CLI a killed run left, alone, and leaves its nohup gate and a foreign claude running', async () => {
  const home = await mkdtemp(join(tmpdir(), 'arc-launch-ledger-'));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  const executable = join(home, 'claude-stub.js'), gateFile = join(home, 'gate.pid'), ledgerPath = join(home, 'state', 'native-launches.json');
  await writeFile(executable, stub(gateFile)); await chmod(executable, 0o755);
  const first = run(`${process.pid}.a`), second = run(`${process.pid}.b`);

  // The first run: its session CLI carries the run's marker, as every CLI the Controller spawns does, and is recorded as it starts.
  const catalog = { list: async () => [], info: async (sessionId: string) => ({ sessionId, summary: 'Stub', lastModified: Date.now(), cwd: home }), messages: async () => [] };
  const provider = new ClaudeAgentProvider({ executable, env: { CLAUDE_CONFIG_DIR: join(home, 'profile'), [NATIVE_LAUNCH_VARIABLE]: formatLaunchMarker(first) }, requestTimeoutMs: 8000, catalog: catalog as never });
  const directory = createManagedStdioDirectory('claude', 'Claude', provider, [], { root: join(home, 'directory'), terminateAfterMs: 2000, terminateGraceMs: 1000 });
  const machineFirst = machineNativeProcesses(first, undefined, ledgerPath);
  const firstRun = createNativeReconciler({ ...machineFirst, controllerPid: process.pid, marker: first, registry: createNativeProcessRegistry(), now: () => Date.now(), schedule: () => () => {} });
  const id = await directory.create({ cwd: home } as never);
  const session = await directory.open(id);
  const cli = (await directory.incidentFacts!(id)).nativeProcess!.pid!;
  cleanup.push(async () => { kill(cli); await directory.close?.().catch(() => undefined); });
  await firstRun.record([cli]);
  expect(parseLedger(await readFile(ledgerPath, 'utf8')).map(entry => entry.pid)).toEqual([cli]);
  await session.sendMessage('start the gate');
  await expect.poll(async () => Number((await readFile(gateFile, 'utf8').catch(() => '')).trim()) || undefined, { timeout: 8000 }).toBeGreaterThan(1);
  const gate = Number((await readFile(gateFile, 'utf8')).trim());
  cleanup.push(async () => kill(gate));
  // The owner's own claude, outside the Controller; it even carries the first run's marker, as one started from a session's shell would.
  const foreign = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)', 'claude', '--resume', id], { detached: true, stdio: 'ignore', env: { ...process.env, [NATIVE_LAUNCH_VARIABLE]: formatLaunchMarker(first) } });
  foreign.unref();
  cleanup.push(async () => kill(foreign.pid));

  // The first run dies without stopping anything; the second starts on the same state.
  const machineSecond = machineNativeProcesses(second, undefined, ledgerPath);
  const secondRun = createNativeReconciler({ ...machineSecond, controllerPid: process.pid, marker: second, registry: createNativeProcessRegistry(), now: () => Date.now(), schedule: () => () => {} });
  secondRun.start();
  await secondRun.earlierRunEnded();
  secondRun.close();

  await expect.poll(() => alive(cli), { timeout: 8000 }).toBe(false);
  expect(alive(gate)).toBe(true);
  expect(alive(foreign.pid!)).toBe(true);
  expect(secondRun.counts().orphan).toBe(1);
  expect(parseLedger(await readFile(ledgerPath, 'utf8'))).toEqual([]);
});
