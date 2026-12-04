// A real stub CLI that answers the SDK's control requests and then ignores SIGTERM, as a Claude Code process stuck under swap does.
import {mkdtemp, rm, writeFile, chmod, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {expect, it, vi} from 'vitest';
import {ClaudeAgentProvider} from './provider.js';

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

const stubborn = (pidFile: string) => `#!${process.execPath}
const {spawn}=require('node:child_process');const {writeFileSync}=require('node:fs');
const grandchild=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000);"],{stdio:'ignore'});
writeFileSync(${JSON.stringify(pidFile)},String(grandchild.pid));
process.on('SIGTERM',()=>{});setInterval(()=>{},1000);
let buffer='';process.stdin.on('data',chunk=>{buffer+=chunk;let at;while((at=buffer.indexOf('\\n'))>=0){const line=buffer.slice(0,at);buffer=buffer.slice(at+1);
 let message;try{message=JSON.parse(line);}catch{continue;}
 if(message.type==='control_request')process.stdout.write(JSON.stringify({type:'control_response',response:{subtype:'success',request_id:message.request_id,response:{commands:[],agents:[],models:[],output_style:'default',available_output_styles:[],account:{}}}})+'\\n');}});
`;

it('ends a CLI that ignores SIGTERM by pid and its group, so a dispose stuck on it settles and the session is gone', async () => {
  const home = await mkdtemp(join(tmpdir(), 'arc-forced-dispose-'));
  try {
    const executable = join(home, 'claude-stub.js'); const pidFile = join(home, 'grandchild.pid');
    await writeFile(executable, stubborn(pidFile)); await chmod(executable, 0o755);
    const provider = new ClaudeAgentProvider({executable, env: {CLAUDE_CONFIG_DIR: join(home, 'profile')}, requestTimeoutMs: 8000});
    const session = await provider.createSession({sessionId: randomUUID(), cwd: home} as never);
    const sessionId = (await session.runtimeInfo()).sessionId;
    const grandchild = await vi.waitFor(async () => { const pid = Number(await readFile(pidFile, 'utf8')); expect(pid).toBeGreaterThan(0); return pid; }, {timeout: 3000});
    const disposing = session.dispose();
    let settled = false; void disposing.then(() => { settled = true; }, () => { settled = true; });
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(settled).toBe(false);
    await provider.terminateSession(sessionId, 150);
    await expect(disposing).resolves.toBeUndefined();
    expect(alive(grandchild)).toBe(false);
    await expect(provider.releaseSession(sessionId)).resolves.toBeUndefined();
  } finally { await rm(home, {recursive: true, force: true}); }
}, 20000);
