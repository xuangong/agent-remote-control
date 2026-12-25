// Only a registered uplink can redeem a one-use operation with its own Relay.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { deviceMessage, isDeviceOperation, type DeviceOperation } from '@orchardworks/agent-remote-protocol';
import type { AgentRemoteHttpResult, RemoteHostControlRequest } from '@orchardworks/agent-session-runtime';

import { type createControllerUpdater, UpdateRefused } from './controller-update.js';

const execute = promisify(execFile);
interface Desktop {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  run(file: string, args: string[], options: { timeout: number; env?: NodeJS.ProcessEnv; windowsHide?: boolean }): Promise<{ stdout: string }>;
}
const desktop: Desktop = { platform: process.platform, env: process.env, run: execute };

export async function confirmEnrollment(op: DeviceOperation, { platform, env, run } = desktop): Promise<boolean> {
  const message = [
    op.version === 'arc-device-v2' ? (op.grant.scope === 'controller-update'
      ? 'Trust this browser across sign-ins to install newer compatible official Controller updates and restart until revoked?'
      : 'Trust this browser across sign-ins to change coding agent executables until revoked?') :
    'Trust this browser to change coding agent executables until sign-out or revocation?',
    ...(op.grant.scope === 'controller-update'
      ? ['This uses your current computer login. Other software running as you can change local files.'] : []),
    'Only approve if you started setup and the code matches.',
    'Code: ' + op.nonce.slice(0, 8), 'Relay: ' + op.origin, 'Account ID: ' + encodeURIComponent(op.subject),
    'Host: ' + encodeURIComponent(op.grant.hostId), 'Installation: ' + encodeURIComponent(op.grant.installationId),
  ].join('\n');
  const timeout = 22000;
  // User input is always data, never part of a command or script.
  try {
    if (platform === 'darwin') {
      const script = 'on run argv\n activate\n display dialog (item 1 of argv) with title "ARC device trust" buttons {"Cancel", "Trust"} default button "Cancel" cancel button "Cancel"\nend run';
      await run('/usr/bin/osascript', ['-e', script, message], { timeout });
      return true;
    }
    if (platform === 'win32') {
      const root = env.SystemRoot || env.SYSTEMROOT;
      if (!root) return false;
      const script = [
        "$ErrorActionPreference = 'Stop'",
        'if (![Environment]::UserInteractive -or [Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) { exit 1 }',
        'Add-Type -AssemblyName PresentationFramework',
        'if ([System.Windows.MessageBox]::Show($env:ARC_TRUST_PROMPT,"ARC device trust","YesNo","Warning","No") -eq "Yes") { Write-Output "approved" }',
      ].join('\n');
      const { stdout } = await run(root + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', script], {
        env: { SystemRoot: root, ARC_TRUST_PROMPT: message }, windowsHide: true, timeout,
      });
      return stdout.trim() === 'approved';
    }
    if (platform === 'linux' && (env.DISPLAY?.trim() || env.WAYLAND_DISPLAY?.trim())) {
      await run('/usr/bin/zenity', ['--question', '--no-markup', '--default-cancel', '--title=ARC device trust', '--text=' + message], { timeout });
      return true;
    }
  } catch { return false; }
  return false;
}

export function trustedControl(options: {
  rememberUpdate?: ((op: DeviceOperation) => Promise<void>) | undefined;
  updater?: Pick<ReturnType<typeof createControllerUpdater>, 'request'>;
  origin: string; installationId: string; hostId(): Promise<string | undefined>; current(): boolean;
  credential(): string; confirm?(op: DeviceOperation): Promise<boolean>;
  control(request: RemoteHostControlRequest): Promise<AgentRemoteHttpResult>;
}) {
  const denied = { status: 403, body: '{"error":"Device authorization failed."}' };
  return async (request: RemoteHostControlRequest): Promise<AgentRemoteHttpResult> => {
    if (request.path !== '/remote/trusted-device') return options.control(request);
    try {
      const { ticket } = JSON.parse(request.body ?? '{}');
      const url = new URL('/auth/trusted-devices/redeem', options.origin);
      if (!options.confirm || !options.current() || request.method !== 'POST' || typeof ticket !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(ticket) || (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) return denied;
      const redeem = (body: object) => fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6000),
        headers: { authorization: 'Bearer ' + options.credential(), 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const response = await redeem({ ticket });
      if (!response.ok) return denied;
      const { operation: op, signature, continuation } = await response.json() as { operation: unknown; signature: unknown; continuation?: string };
      if (!isDeviceOperation(op) || typeof signature !== 'string' || op.origin !== options.origin ||
        op.grant.installationId !== options.installationId || op.grant.hostId !== await options.hostId()) return denied;
      const publicKey = await crypto.subtle.importKey('raw', Buffer.from(op.grant.publicKey, 'base64'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, Buffer.from(signature, 'base64'),
        new TextEncoder().encode(deviceMessage(op))) || op.expiresAt <= Date.now() || !options.current()) return denied;
      if (op.action === 'enroll') {
        if (!await options.confirm(op) || !options.current() || op.expiresAt <= Date.now()) return denied;
        if (op.grant.scope === 'controller-update' && options.rememberUpdate) {
          await options.rememberUpdate(op);
          if (!options.current() || op.expiresAt <= Date.now()) return denied;
        }
        return { status: 200, body: '{"approved":true}' };
      }
      if ('operationId' in op.action) {
        if (!options.updater || typeof continuation !== 'string') return denied;
        const status = await options.updater.request(op.action.version, op.action.operationId, false, {
          operation: { ...op, action: op.action },
          async authorizeRestart() {
            if (!options.current()) return false;
            const check = await redeem({ ticket: continuation, activation: true });
            return check.ok && (await check.json() as { approved?: boolean }).approved === true && options.current();
          },
        });
        return { status: 202, body: JSON.stringify(status) };
      }
      return options.control({ requestId: request.requestId, method: 'POST', path: '/remote/provider-executable', body: JSON.stringify(op.action) });
    } catch (error) { return error instanceof UpdateRefused ? error.response() : denied; }
  };
}
