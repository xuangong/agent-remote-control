// Only a registered uplink can redeem a one-use operation with its own Relay.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { deviceMessage, isDeviceOperation, type DeviceOperation } from '@orchardworks/agent-remote-protocol';
import type { AgentRemoteHttpResult, RemoteHostControlRequest } from '@orchardworks/agent-session-runtime';

const execute = promisify(execFile);
export async function confirmEnrollment(op: DeviceOperation): Promise<boolean> {
  const message = [
    'Trust this browser to change coding agent executables until sign-out or revocation?',
    'Only approve if you started setup and the code matches.',
    'Code: ' + op.nonce.slice(0, 8), 'Relay: ' + op.origin, 'Account ID: ' + encodeURIComponent(op.subject),
    'Host: ' + encodeURIComponent(op.grant.hostId), 'Installation: ' + encodeURIComponent(op.grant.installationId),
  ].join('\n');
  const timeout = 22000;
  // User input is always data, never part of a command or script.
  if (process.platform === 'darwin') {
    const script = 'on run argv\n display dialog (item 1 of argv) with title "ARC device trust" buttons {"Cancel", "Trust"} default button "Cancel" cancel button "Cancel"\nend run';
    await execute('/usr/bin/osascript', ['-e', script, message], { timeout });
  } else if (process.platform === 'win32') {
    const script = 'Add-Type -AssemblyName PresentationFramework; if ([System.Windows.MessageBox]::Show($env:ARC_TRUST_PROMPT,"ARC device trust","YesNo","Warning","No") -ne "Yes") {exit 1}';
    await execute(process.env.SystemRoot + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { SystemRoot: process.env.SystemRoot, ARC_TRUST_PROMPT: message }, timeout,
    });
  } else if (process.platform === 'linux') {
    await execute('/usr/bin/zenity', ['--question', '--no-markup', '--default-cancel', '--title=ARC device trust', '--text=' + message], { timeout });
  } else return false;
  return true;
}

export function trustedControl(options: {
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
      const response = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6000),
        headers: { authorization: 'Bearer ' + options.credential(), 'content-type': 'application/json' }, body: JSON.stringify({ ticket }) });
      if (!response.ok) return denied;
      const { operation: op, signature } = await response.json() as { operation: unknown; signature: unknown };
      if (!isDeviceOperation(op) || typeof signature !== 'string' || op.origin !== options.origin ||
        op.grant.installationId !== options.installationId || op.grant.hostId !== await options.hostId()) return denied;
      const publicKey = await crypto.subtle.importKey('raw', Buffer.from(op.grant.publicKey, 'base64'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, Buffer.from(signature, 'base64'),
        new TextEncoder().encode(deviceMessage(op))) || op.expiresAt <= Date.now() || !options.current()) return denied;
      if (op.action === 'enroll') {
        if (!await options.confirm(op) || !options.current() || op.expiresAt <= Date.now()) return denied;
        return { status: 200, body: '{"approved":true}' };
      }
      return options.control({ requestId: request.requestId, method: 'POST', path: '/remote/provider-executable', body: JSON.stringify(op.action) });
    } catch { return denied; }
  };
}
