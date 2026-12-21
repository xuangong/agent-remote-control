import { generateKeyPairSync, sign } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { commandChannel, localCommand } from './command-client.js';
import { dispatchHostRequest } from './host-command.js';
import { localOwner, ownerMessage } from './local-owner.js';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const anchor = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const approve = async (message: string) => sign(null, Buffer.from(message), privateKey).toString('base64');
const status = { command: 'team-status' };

function fixture() {
  const teamStatus = vi.fn(async () => ({ queued: 3 }));
  const describe = vi.fn(async () => ({ id: 'test' }));
  const host = vi.fn(async () => ({ status: 200, data: { revision: '1' } }));
  const forwardCommand = vi.fn(async () => ({ result: { forwarded: true } }));
  return { teamStatus, describe, host, forwardCommand, relay: host, id: async () => 'test' };
}

it('keeps private state and owner changes behind explicit approval before local access or forwarding', async () => {
  const ports = fixture();
  for (const request of [status, { command: 'providers', action: 'path' }, { command: 'note', action: 'set', host: 'other' }]) {
    for (const caller of [{ kind: 'session' }, { kind: 'owner' }, undefined] as const) {
      expect(await dispatchHostRequest(request, caller!, 'test', ports)).toMatchObject({ error: { code: 'forbidden' } });
    }
  }
  expect(await dispatchHostRequest({ ...status, host: 'other' }, { kind: 'owner', localApproval: true }, 'test', ports))
    .toMatchObject({ error: { code: 'forbidden' } });
  for (const port of [ports.teamStatus, ports.host, ports.forwardCommand]) expect(port).not.toHaveBeenCalled();
});

it('accepts a signed local command once and preserves ordinary management without a prompt', async () => {
  const ports = fixture(), owner = localOwner('installation', anchor);
  const send = async ({ action, request, nonce, signature }: Record<string, unknown>) => {
    if (action === 'owner-challenge') return owner.challenge();
    const caller = owner.caller({ action, request, nonce, signature });
    const answer = await dispatchHostRequest(request, caller, 'test', ports);
    expect(owner.caller({ action, request, nonce, signature }).localApproval).toBe(false);
    return answer;
  };
  const prompt = vi.fn(approve);
  expect(await localCommand('host', { command: 'read' }, send, prompt)).toEqual({ result: { host: { id: 'test' } } });
  expect(prompt).not.toHaveBeenCalled();
  expect(await localCommand('host', status, send, prompt)).toEqual({ result: { hostId: 'test', queued: 3 } });
  expect(ports.teamStatus).toHaveBeenCalledOnce();
  expect(await localCommand('host', { command: 'note', action: 'set', host: 'other' }, send, prompt))
    .toEqual({ result: { forwarded: true } });
  expect(prompt).toHaveBeenCalledTimes(2);
});

it('requires a configured trust anchor, the same request and installation, and a fresh challenge', async () => {
  for (const value of [undefined, 'invalid']) expect(localOwner('test', value).challenge()).toMatchObject({ error: { code: 'forbidden' } });
  let now = 0;
  const owner = localOwner('test', anchor, () => now);
  for (const reason of ['expired', 'installation', 'request', 'unsigned']) {
    const nonce = owner.challenge().result!.nonce;
    const signature = await approve(ownerMessage(reason === 'installation' ? 'other' : 'test', nonce, status));
    if (reason === 'expired') now += 120_000;
    expect(owner.caller({ action: 'host', request: reason === 'request' ? { command: 'read' } : status, nonce, signature: reason === 'unsigned' ? undefined : signature }).localApproval).toBe(false);
  }
});

it('rejects incomplete session identity before selecting a management channel', async () => {
  const management = vi.fn(async () => undefined);
  await expect(commandChannel({ AGENT_REMOTE_SESSION_SOCKET: 'fixture' }, management)).rejects.toMatchObject({ code: 'no_identity' });
  expect(management).not.toHaveBeenCalled();
});
