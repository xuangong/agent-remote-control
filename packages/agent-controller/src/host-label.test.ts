import { describe, expect, it } from 'vitest';
import { hostDirectory, withHost, type HostAnswer as CommandAnswer } from './host-label.js';

const hosts = [{ id: 'host-1', name: 'Mac mini' }, { id: 'host-2', name: 'Main Mac', machineName: 'homelab', nameSet: true }];
const directory = (answer: CommandAnswer | Error = { result: { hosts } }, own: string | null = 'host-1') => {
  let asked = 0;
  const value = hostDirectory(async (command) => {
    asked += 1;
    if (command === 'read') return own ? { result: { host: { id: own } } } : { error: { code: 'host_unregistered', message: 'x' } };
    if (answer instanceof Error) throw answer;
    return answer;
  });
  return { value, asked: () => asked };
};

describe('the Host a session command names', () => {
  it('adds the Host of a read session, named as the Relay lists it', async () => {
    const result = await withHost({ command: 'read', target: 'host-2/codex/s1' }, { session: { address: 'host-2/codex/s1' }, entries: [] }, directory().value);
    expect(result).toEqual({ session: { address: 'host-2/codex/s1' }, entries: [], host: { id: 'host-2', name: 'Main Mac' } });
  });

  it('adds the Host of an inspected session', async () => {
    expect(await withHost({ command: 'inspect', target: 'host-1/claude/a' }, { session: { address: 'host-1/claude/a' } }, directory().value)).toMatchObject({ host: { id: 'host-1', name: 'Mac mini' } });
  });

  it('adds the Host of a list from the sessions it holds, or from --host when there are none', async () => {
    const withSessions = await withHost({ command: 'list' }, { sessions: [{ address: 'host-2/codex/s1' }] }, directory().value);
    expect(withSessions).toMatchObject({ host: { id: 'host-2', name: 'Main Mac' } });
    expect(await withHost({ command: 'list', host: 'host-2' }, { sessions: [] }, directory().value)).toMatchObject({ host: { id: 'host-2' } });
  });

  it('names this computer\'s Host for a session that is addressed as local, or a list with no Host named', async () => {
    expect(await withHost({ command: 'read', target: 'local/codex/s1' }, { session: { address: 'host-1/codex/s1' } }, directory().value)).toMatchObject({ host: { id: 'host-1', name: 'Mac mini' } });
    expect(await withHost({ command: 'list' }, { sessions: [] }, directory().value)).toMatchObject({ host: { id: 'host-1', name: 'Mac mini' } });
  });

  it('gives the id alone when the Relay cannot be asked, and never fails the command', async () => {
    for (const answer of [new Error('down'), { error: { code: 'signed_out', message: 'x' } } as CommandAnswer]) {
      expect(await withHost({ command: 'read', target: 'host-2/codex/s1' }, { session: { address: 'host-2/codex/s1' } }, directory(answer).value)).toEqual({ session: { address: 'host-2/codex/s1' }, host: { id: 'host-2' } });
    }
  });

  it('leaves a command that names no Host, and a result that has none, as it is', async () => {
    expect(await withHost({ command: 'send', target: 'host-1/codex/s1' }, { sent: true }, directory().value)).toEqual({ sent: true });
    expect(await withHost({ command: 'list' }, { sessions: [] }, directory(undefined, null).value)).toEqual({ sessions: [] });
  });

  it('asks the Relay for the Host list once', async () => {
    const run = directory();
    await withHost({ command: 'read', target: 'host-1/codex/a' }, { session: { address: 'host-1/codex/a' } }, run.value);
    await withHost({ command: 'read', target: 'host-2/codex/b' }, { session: { address: 'host-2/codex/b' } }, run.value);
    expect(run.asked()).toBe(1);
  });
});

describe('the Hosts a Window uses', () => {
  it('names the Host of every view that is bound to a session', async () => {
    const window = { id: 'w', views: [{ id: 'v1', binding: { hostId: 'host-2' } }, { id: 'v2' }, { id: 'v3', binding: { hostId: 'host-9' } }] };
    expect(await directory().value.viewHosts(window as never)).toEqual({ v1: { id: 'host-2', name: 'Main Mac' }, v3: { id: 'host-9' } });
  });
});

describe('the system of the Host a command names', () => {
  const environment = { detectedAt: 1, os: { platform: 'darwin', name: 'macOS', arch: 'arm64', release: '25.2.0' }, wsl: false, container: false, shell: { source: 'unknown' }, shells: [], browsers: [], vscode: { status: 'unknown' } };
  it('carries the system the Host reported beside its name', async () => {
    const listed = { result: { hosts: [{ id: 'host-1', name: 'Mac mini', environment }, { id: 'host-2', name: 'Old', online: true }] } } as CommandAnswer;
    expect(await withHost({ command: 'read', target: 'host-1/codex/s1' }, { session: { address: 'host-1/codex/s1' } }, directory(listed).value))
      .toMatchObject({ host: { id: 'host-1', name: 'Mac mini', os: { family: 'macos', name: 'macOS', version: '26', arch: 'arm64' } } });
    expect((await withHost({ command: 'read', target: 'host-2/codex/s1' }, { session: { address: 'host-2/codex/s1' } }, directory(listed).value)).host).toEqual({ id: 'host-2', name: 'Old' });
  });
  it('reads the system from a compact Host row too', async () => {
    const listed = { result: { hosts: [{ id: 'host-1', name: 'Mac mini', os: { family: 'macos', name: 'macOS', version: '26', arch: 'arm64' } }] } } as CommandAnswer;
    expect((await withHost({ command: 'inspect', target: 'host-1/codex/s1' }, { session: { address: 'host-1/codex/s1' } }, directory(listed).value)).host)
      .toMatchObject({ os: { family: 'macos' } });
  });
});
