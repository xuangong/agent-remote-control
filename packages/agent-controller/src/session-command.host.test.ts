import { describe, expect, it } from 'vitest';
import type { CommandAnswer, CommandChannel } from './command-client.js';
import { runSessionCommand, sessionRequest } from './session-command.js';

const hosts = [
  { id: 'host-1', name: 'Mac mini', online: true },
  { id: 'host-2', name: 'Main Mac', online: true },
  { id: 'host-3', name: 'Laptop', online: false },
  { id: 'host-4', name: 'Broken', online: true },
];
const session = (host: string, id: string, title: string, cwd = '/work') => ({ address: `${host}/codex/${id}`, providerId: 'codex', title, cwd, updatedAt: '2026-12-01T00:00:00Z', state: 'idle' });

function run(args: string[], answer: (scope: string, request: Record<string, unknown>) => CommandAnswer) {
  const requests: Array<[string, Record<string, unknown>]> = [];
  const channel: CommandChannel = { caller: 'owner', call: async (scope, request) => { requests.push([scope, request]); return answer(scope, request); } };
  let output = '';
  const code = runSessionCommand(args, {}, text => { output += text; }, { channel });
  return { requests, code, output: () => JSON.parse(output) };
}
const relay = (scope: string, request: Record<string, unknown>, session?: (request: Record<string, unknown>) => CommandAnswer): CommandAnswer =>
  scope === 'host' ? (request.command === 'list' ? { result: { hosts } } : { result: { host: { id: 'host-1' } } }) : session!(request);

describe('session output names the computer', () => {
  it('session read carries host { id, name }, with a history and without (--limit 0)', async () => {
    for (const args of [['read', 'host-2/codex/s1'], ['read', 'host-2/codex/s1', '--limit', '0']]) {
      const call = run(args, (scope, request) => relay(scope, request, () => ({ result: { session: { address: 'host-2/codex/s1', providerId: 'codex' }, entries: [] } })));
      expect(await call.code).toBe(0);
      expect(call.output()).toMatchObject({ session: { address: 'host-2/codex/s1' }, host: { id: 'host-2', name: 'Main Mac' } });
    }
  });

  it('session list and session inspect carry it too, and a failed Host lookup leaves the id', async () => {
    const listed = run(['list'], (scope, request) => relay(scope, request, () => ({ result: { sessions: [session('host-1', 'a', 'One')] } })));
    expect(await listed.code).toBe(0);
    expect(listed.output().host).toEqual({ id: 'host-1', name: 'Mac mini' });
    const inspected = run(['inspect', 'host-2/codex/s1'], (scope, request) => scope === 'host' ? { error: { code: 'signed_out', message: 'x' } } : { result: { session: { address: 'host-2/codex/s1' } } });
    expect(await inspected.code).toBe(0);
    expect(inspected.output().host).toEqual({ id: 'host-2' });
  });

  it('does not ask for Hosts when a command changes something', async () => {
    const call = run(['cancel', 'host-2/codex/s1', '--operation-id', 'op-1'], (scope, request) => relay(scope, request, () => ({ result: { cancelled: true } })));
    expect(await call.code).toBe(0);
    expect(call.requests.map(([scope]) => scope)).toEqual(['session']);
  });
});

describe('session find', () => {
  it('parses a text and a limit', async () => {
    expect(await sessionRequest(['find', 'billing', 'fix'])).toEqual({ command: 'find', text: 'billing fix' });
    expect(await sessionRequest(['find', 'x', '--limit', '5'])).toEqual({ command: 'find', text: 'x', limit: 5 });
    await expect(sessionRequest(['find'])).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(sessionRequest(['find', 'x', '--limit', '0'])).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('finds sessions by title, directory or address on every online Host, each with its Host, and lists the Hosts it could not read', async () => {
    const call = run(['find', 'Billing'], (scope, request) => relay(scope, request, ({ host }) => {
      if (host === 'host-1') return { result: { sessions: [session('host-1', 'a', 'Unrelated'), session('host-1', 'b', 'billing export')] } };
      if (host === 'host-2') return { result: { sessions: [session('host-2', 'c', 'Quarterly', '/work/BILLING-api')] } };
      return { error: { code: 'host_timeout', message: 'The Host did not answer.' } };
    }));
    expect(await call.code).toBe(0);
    expect(call.output()).toEqual({ query: 'Billing',
      sessions: [{ ...session('host-1', 'b', 'billing export'), host: { id: 'host-1', name: 'Mac mini' } }, { ...session('host-2', 'c', 'Quarterly', '/work/BILLING-api'), host: { id: 'host-2', name: 'Main Mac' } }],
      unreachableHosts: [{ id: 'host-3', name: 'Laptop', reason: 'offline' }, { id: 'host-4', name: 'Broken', reason: 'host_timeout' }] });
    expect(call.requests.filter(([scope]) => scope === 'session').map(([, request]) => request.host).sort()).toEqual(['host-1', 'host-2', 'host-4']);
  });

  it('reads further pages of a Host while it has them, to a bound, and stops at the limit', async () => {
    const pages = new Map<string, number>();
    const call = run(['find', 'hit', '--limit', '2'], (scope, request) => relay(scope, request, ({ host, cursor }) => {
      pages.set(String(host), (pages.get(String(host)) ?? 0) + 1);
      return { result: { sessions: [session(String(host), `s${pages.get(String(host))}`, 'hit')], ...(cursor === 'forever' || true ? { nextCursor: 'more' } : {}) } };
    }));
    expect(await call.code).toBe(0);
    expect(call.output().sessions).toHaveLength(2);
    expect(call.output().truncated).toBe(true);
    for (const count of pages.values()) expect(count).toBeLessThanOrEqual(4);
  });
});
