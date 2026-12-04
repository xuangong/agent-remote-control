import {spawn} from 'node:child_process';
import {describe,expect,it,vi} from 'vitest';
import {ClaudeNativeProcess,closeWithin} from './native-process.js';

it('waits for native process exit rather than accepting stdin close as release', async () => {
 const runtime=new ClaudeNativeProcess();
 const child=runtime.spawn({command:process.execPath,args:['-e',"process.stdin.resume(); process.stdin.on('end',()=>setTimeout(()=>process.exit(0),150));"],env:process.env,signal:new AbortController().signal});
 child.stdin.end();let exited=false;const waiting=runtime.waitForExit(2000).then(()=>{exited=true;});
 await new Promise(resolve=>setTimeout(resolve,20));expect(exited).toBe(false);await waiting;
 expect(child.exitCode).toBe(0);
});

it('does not confirm release without a started native process', async () => {
 await expect(new ClaudeNativeProcess().waitForExit(50)).rejects.toThrow(/not started/);
});

it('confirms no writer exists when process creation itself fails', async () => {
 const runtime=new ClaudeNativeProcess();
 runtime.spawn({command:'/arc-nonexistent-claude-binary',args:[],env:process.env,signal:new AbortController().signal});
 await expect(runtime.waitForExit(1000)).resolves.toBeUndefined();
});

const ignoringTerm="process.on('SIGTERM',()=>{});setInterval(()=>{},1000);console.log('ready');";
const readyChild=async(runtime:ClaudeNativeProcess,script:string)=>{
 const child=runtime.spawn({command:process.execPath,args:['-e',script],env:process.env,signal:new AbortController().signal});
 await new Promise<void>(resolve=>child.stdout!.once('data',()=>resolve()));return child;
};

it('ends a process that stops on SIGTERM with that signal alone', async () => {
 const runtime=new ClaudeNativeProcess();const child=await readyChild(runtime,"process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},1000);console.log('ready');");
 await expect(runtime.terminate(2000)).resolves.toBe('terminated');
 expect(child.exitCode).toBe(0);
});

it('ends a process that ignores SIGTERM with SIGKILL after the grace', async () => {
 const runtime=new ClaudeNativeProcess();const child=await readyChild(runtime,ignoringTerm);
 const began=Date.now();
 await expect(runtime.terminate(150)).resolves.toBe('killed');
 expect(child.signalCode).toBe('SIGKILL');expect(Date.now()-began).toBeGreaterThanOrEqual(140);
});

const alive=(pid:number)=>{try {process.kill(pid,0);return true;} catch {return false;}};
const grandchildScript=`const {spawn}=require('node:child_process');
const grandchild=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000);"],{stdio:'ignore'});
process.on('SIGTERM',()=>{});setInterval(()=>{},1000);console.log('ready '+grandchild.pid);`;

it('ends the process group it started, including a child that ignores SIGTERM, and no process outside it', async () => {
 const runtime=new ClaudeNativeProcess();
 const bystander=spawn(process.execPath,['-e','setInterval(()=>{},1000);'],{stdio:'ignore'});
 const child=runtime.spawn({command:process.execPath,args:['-e',grandchildScript],env:process.env,signal:new AbortController().signal});
 const grandchildPid=await new Promise<number>(resolve=>child.stdout!.once('data',chunk=>resolve(Number(String(chunk).split(' ')[1]))));
 try {
  await expect(runtime.terminate(150)).resolves.toBe('killed');
  await vi.waitFor(()=>expect(alive(grandchildPid)).toBe(false),{timeout:2000});
  expect(alive(bystander.pid!)).toBe(true);
 } finally {bystander.kill('SIGKILL');}
});

it('signals nothing for a process that already exited or was never started', async () => {
 const never=new ClaudeNativeProcess();
 await expect(never.terminate(50)).resolves.toBe('exited');
 const runtime=new ClaudeNativeProcess();
 runtime.spawn({command:process.execPath,args:['-e','0'],env:process.env,signal:new AbortController().signal});
 await runtime.waitForExit(2000);
 await expect(runtime.terminate(50)).resolves.toBe('exited');
});

describe('closing a part of a session within a bound', () => {
 it('reports a close that never settles as stalled instead of waiting for it', async () => {
  vi.useFakeTimers();
  try {
   const stalled=closeWithin(()=>new Promise<void>(()=>{}),5000);
   await vi.advanceTimersByTimeAsync(5000);
   await expect(stalled).resolves.toBe(false);
  } finally {vi.useRealTimers();}
 });
 it('passes a close that settles, or fails, as finished', async () => {
  await expect(closeWithin(async()=>{},5000)).resolves.toBe(true);
  await expect(closeWithin(async()=>{throw new Error('already closed');},5000)).resolves.toBe(true);
 });
});
