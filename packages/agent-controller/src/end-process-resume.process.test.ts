// A real stub Claude CLI behind the real Claude provider and the managed directory: the process of an idle session is ended from outside, and the next open resumes it.
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { ClaudeAgentProvider } from '@orchardworks/agent-provider-claude';
import { createEndProcess } from './maintenance/end-process.js';
import type { TrackedProcess } from './maintenance/types.js';
import { trackedNativeProcesses } from './maintenance/tracked-processes.js';
import { createManagedStdioDirectory } from './stdio-directory.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** A CLI that answers the SDK's control requests, records how it was started and what it was asked, and answers each user message with `pong`. */
const stub = (log: string) => `#!${process.execPath}
const {appendFileSync}=require('node:fs');
appendFileSync(${JSON.stringify(log)},JSON.stringify({start:process.argv.slice(2),pid:process.pid})+'\\n');
const send=message=>process.stdout.write(JSON.stringify(message)+'\\n');
let buffer='';process.stdin.on('data',chunk=>{buffer+=chunk;let at;while((at=buffer.indexOf('\\n'))>=0){const line=buffer.slice(0,at);buffer=buffer.slice(at+1);
 let message;try{message=JSON.parse(line);}catch{continue;}
 if(message.type==='control_request')send({type:'control_response',response:{subtype:'success',request_id:message.request_id,response:{commands:[],agents:[],models:[],output_style:'default',available_output_styles:[],account:{}}}});
 if(message.type==='user'){appendFileSync(${JSON.stringify(log)},JSON.stringify({asked:message.message.content})+'\\n');
  send({type:'assistant',uuid:message.uuid+'-a',session_id:message.session_id,message:{id:'m-'+message.uuid,role:'assistant',content:[{type:'text',text:'pong'}],usage:{}}});
  send({type:'result',subtype:'success',uuid:message.uuid+'-r',session_id:message.session_id,user_message_uuid:message.uuid,is_error:false,result:'pong',usage:{},modelUsage:{},queued_turn_count:0});}}});
`;

it.skipIf(process.platform === 'win32')('ends the process of an idle Claude session, forgets its runtime, and the next open resumes the session from its transcript', async () => {
  const home = await mkdtemp(join(tmpdir(), 'arc-end-process-resume-'));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  const log = join(home, 'cli.log'), executable = join(home, 'claude-stub.js');
  await writeFile(executable, stub(log)); await chmod(executable, 0o755); await writeFile(log, '');
  // The transcript the CLI would have written: it exists once the first message went in.
  let transcript = false;
  const catalog = { list: async () => [], info: async (sessionId: string) => transcript ? { sessionId, summary: 'Resumable', lastModified: Date.now(), cwd: home } : undefined, messages: async () => [] };
  const provider = new ClaudeAgentProvider({ executable, env: { CLAUDE_CONFIG_DIR: join(home, 'profile') }, requestTimeoutMs: 8000, catalog: catalog as never });
  const directory = createManagedStdioDirectory('claude', 'Claude', provider, [], { root: join(home, 'state'), terminateAfterMs: 2000, terminateGraceMs: 1000 });
  cleanup.push(async () => { await directory.close?.().catch(() => undefined); });

  const id = await directory.create({ cwd: home } as never);
  const ask = async (text: string) => {
    const session = await directory.open(id);
    await session.sendMessage(text);
    await expect.poll(async () => (await session.runtimeInfo()).status, { timeout: 8000 }).toBe('idle');
  };
  await ask('first'); transcript = true;
  const trackedNow = () => trackedNativeProcesses({ bindings: () => [{ providerId: 'claude', nativeSessionId: id }], titles: async () => new Map(),
    facts: async (_provider, session) => { const process = (await directory.incidentFacts!(session)).nativeProcess; return process ? { ...(process.pid === undefined ? {} : { pid: process.pid }), alive: process.alive } : undefined; } }, 'local');
  const [before] = await trackedNow();
  expect(before).toMatchObject({ alive: true });

  const recorded: string[] = [];
  const ending = createEndProcess({ tracked: trackedNow, end: async (item: TrackedProcess, graceMs) => directory.endNativeProcess!(item.nativeSessionId, graceMs),
    release: async () => undefined, record: async entry => { recorded.push(entry.outcome); }, graceMs: 1000 });
  expect(await ending.request({ address: before!.address })).toMatchObject({ status: 200, body: { pid: before!.pid, outcome: 'terminated', released: true } });
  expect(alive(before!.pid)).toBe(false);

  await ask('second');
  const lines = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const starts = lines.filter(line => line.start);
  expect(starts).toHaveLength(2);
  expect(starts[1].start).toContain(`--resume=${id}`);
  expect(starts[0].start).not.toContain(`--resume=${id}`);
  expect(starts[1].pid).not.toBe(before!.pid);
  expect(lines.filter(line => line.asked).map(line => JSON.stringify(line.asked))).toEqual([expect.stringContaining('first'), expect.stringContaining('second')]);
  expect(recorded).toEqual(['completed']);
}, 30_000);
