import {spawn} from 'node:child_process';
import type {SpawnOptions, SpawnedProcess} from '@anthropic-ai/claude-agent-sdk';
import {deadline} from './channel.js';

/** Query.close starts shutdown; handoff requires observing the owned process exit. */
export class ClaudeNativeProcess {
 private exited?: Promise<void>;
 private requested = false;
 private pid?: number;
 private group=false;
 private gone = false;
 private startedAt?: number;
 private exit?: {code: number | null; signal: NodeJS.Signals | null};
 constructor(private readonly diagnostic?: (line: string) => void) {}
 readonly spawn = (options: SpawnOptions): SpawnedProcess => {
  const child = spawn(options.command, options.args, {cwd:options.cwd,env:options.env,signal:options.signal,stdio:['pipe','pipe','pipe'],windowsHide:true,
   // Its own process group, so ending the runtime ends what the CLI started under it (tool shells, MCP servers) and nothing else.
   detached:process.platform!=='win32'});
  this.pid = child.pid;
  this.group = process.platform!=='win32';
  this.startedAt = Date.now();
  child.stderr.on('data', chunk=>{try {this.diagnostic?.(String(chunk));} catch {}});
  this.exited = new Promise<void>((resolve)=>{
   // A spawn error without a PID proves that no native writer was created.
   child.once('error', ()=>{if (!child.pid) {this.gone=true;resolve();}});
   child.once('exit', (code,signal)=>{
    this.gone=true;
    this.exit={code,signal};
    try {this.diagnostic?.(JSON.stringify({event:'native_process_exited',providerId:'claude',at:new Date().toISOString(),code,signal,
     outcome:this.requested ? signal || code !== 0 ? 'forced' : 'requested' : 'unexpected'}));} catch {}
    resolve();
   });
  });
  void this.exited.catch(()=>undefined);
  return child;
 };
 requestShutdown(): void {this.requested=true;}
 get started(): boolean {return !!this.exited;}
 /** What an incident record says of the process: its pid and age, whether it runs, and how it ended. Never its arguments or environment. */
 get facts(): {pid?: number; alive: boolean; startedAt?: number; exitCode?: number; signal?: string} | undefined {
  if (!this.exited) return undefined;
  return {alive: !this.gone, ...(this.pid === undefined ? {} : {pid: this.pid}), ...(this.startedAt === undefined ? {} : {startedAt: this.startedAt}),
   ...(this.exit?.code == null ? {} : {exitCode: this.exit.code}), ...(this.exit?.signal ? {signal: this.exit.signal} : {})};
 }
 /** The pid of the process this object started, while it runs. */
 get processId(): number | undefined {return this.gone ? undefined : this.pid;}
 async waitForExit(timeout: number): Promise<void> {
  if (!this.exited) throw new Error('Claude native process was not started; release cannot be confirmed.');
  await deadline(this.exited,timeout,'Claude native process release');
 }
 /**
  * Ends the process this object started, by its recorded pid and the process group it leads: SIGTERM, then SIGKILL once `graceMs` passed without an exit. A process
  * that is already gone, or was never started, is signalled nothing. Rejects when even SIGKILL does not end it within `graceMs`.
  */
 async terminate(graceMs: number): Promise<'exited' | 'terminated' | 'killed'> {
  if (!this.exited || this.gone || this.pid === undefined) return 'exited';
  this.requested = true;
  const send = (signal: NodeJS.Signals) => {
   try {process.kill(this.group ? -this.pid! : this.pid!, signal);} catch {try {process.kill(this.pid!, signal);} catch {/* Already gone. */}}
  };
  send('SIGTERM');
  try {await deadline(this.exited, graceMs, 'Claude native process SIGTERM'); return 'terminated';} catch {/* Escalate. */}
  send('SIGKILL');
  await deadline(this.exited, Math.max(graceMs, 1000), 'Claude native process SIGKILL');
  return 'killed';
 }
}

/** Runs one step of a shutdown for at most `ms`. False when it did not settle in time, so the caller ends the process instead of waiting. */
export async function closeWithin(close: () => Promise<unknown>, ms: number): Promise<boolean> {
 let timer: ReturnType<typeof setTimeout> | undefined;
 try {
  return await Promise.race([close().then(()=>true,()=>true), new Promise<boolean>(resolve=>{timer=setTimeout(()=>resolve(false),ms);})]);
 } finally {clearTimeout(timer);}
}
