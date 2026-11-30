import { createHostBroker } from '@orchardworks/agent-relay-core';
import { connectToRelay } from '@orchardworks/agent-session-runtime/testing';
import { describe, expect, it } from 'vitest';
import { parseUninstallArguments, runUninstallCommand, tellRelayUninstalled, uninstallLocations, type UninstallCommandContext } from './cli-uninstall.js';
import { SHIM_MARKER, type UninstallPorts } from './uninstall.js';

function command(options: { tty?: boolean; answer?: string; files?: Record<string, string>; env?: NodeJS.ProcessEnv } = {}) {
  const out: string[] = [], calls: string[] = [], removed: string[] = [], asked: string[] = [];
  const files: Record<string, string> = { '/h/state': '', '/h/state/connection.json': '{}', ...options.files };
  const ports: UninstallPorts = {
    fs: { exists: async path => path in files, read: async path => files[path], list: async () => [], remove: async path => { removed.push(path); }, removeIfEmpty: async () => false },
    controller: { pid: async () => 99, stop: async () => { calls.push('stop'); } },
    owned: { list: async () => [], stop: async () => undefined },
    skills: async () => ({ written: [], foreign: [] }),
    relay: { server: async () => 'https://relay.example', notify: async () => { calls.push('notify'); return { uninstalledAt: 5 }; } },
  };
  const context: UninstallCommandContext = { platform: 'linux', env: options.env ?? {}, home: '/h', stateDir: '/h/state', tty: options.tty ?? false,
    write: text => { out.push(text); }, ask: async question => { asked.push(question); return options.answer ?? 'n'; }, ports: () => ports };
  return { run: (...args: string[]) => runUninstallCommand(args, context), out: () => out.join(''), calls, removed, asked, context };
}

describe('the uninstall command line', () => {
  it('runs the plan, tells the Relay and prints what it removed and left', async () => {
    const c = command();
    expect(await c.run('--yes')).toBe(0);
    expect(c.calls).toEqual(['stop', 'notify']);
    expect(c.removed).toEqual(['/h/state']);
    expect(c.out()).toContain('This will uninstall the Controller');
    expect(c.out()).toContain('The Relay recorded this computer as uninstalled.');
    expect(c.out()).toMatch(/Removed:\n.*Stopped the Controller\n\s+\/h\/state/);
    expect(c.out()).toContain('Left:');
  });

  it('refuses without --yes and without a terminal, and changes nothing', async () => {
    const c = command({ tty: false });
    expect(await c.run()).toBe(2);
    expect(c.calls).toEqual([]);
    expect(c.removed).toEqual([]);
    expect(c.asked).toEqual([]);
    expect(c.out()).toContain('Nothing was changed. Run it in a terminal to confirm, or add --yes.');
  });

  it('asks on a terminal and stops on no, or goes on at yes', async () => {
    const no = command({ tty: true, answer: '' });
    expect(await no.run()).toBe(0);
    expect(no.asked).toEqual(['Uninstall? [y/N] ']);
    expect(no.calls).toEqual([]);
    expect(no.out()).toContain('Nothing was changed.');
    const yes = command({ tty: true, answer: 'Yes' });
    expect(await yes.run('--keep-data')).toBe(0);
    expect(yes.calls).toEqual(['stop', 'notify']);
    expect(yes.removed).toEqual([]);
  });

  it('exits 1 when something that should go stayed', async () => {
    const c = command();
    const ports = c.context.ports({} as never);
    ports.controller.stop = async () => { throw new Error('busy'); };
    expect(await c.run('--yes')).toBe(1);
    expect(c.out()).toContain('Failed: The Controller could not be stopped: busy');
  });

  it('parses its options and refuses an unknown one', () => {
    expect(parseUninstallArguments(['--keep-data', '--yes', '--bin-dir', '/b', '--prefix', '/p'])).toEqual({ keepData: true, yes: true, binDir: '/b', prefix: '/p' });
    expect(() => parseUninstallArguments(['--wipe'])).toThrow(/Unknown option --wipe/);
    expect(() => parseUninstallArguments(['--bin-dir'])).toThrow(/Missing value for --bin-dir/);
    expect(parseUninstallArguments(['--help'])).toBe('help');
  });
});

describe('where the installer put things', () => {
  const base = { platform: 'linux' as const, home: '/h', stateDir: '/h/state' };
  it('takes the prefix from the option, the running launcher, the shim, and never guesses it', async () => {
    expect((await uninstallLocations({ keepData: false, yes: true, prefix: '/opt/arc' }, { ...base, env: {} })).prefix).toBe('/opt/arc');
    const launcher = '/h/.local/share/agent-remote-controller/packages/0.3.19-abc/node_modules/@orchardworks/agent-remote-controller/dist/launcher.js';
    expect((await uninstallLocations({ keepData: false, yes: true }, { ...base, env: { AGENT_HOST_LAUNCHER: launcher } })).prefix).toBe('/h/.local/share/agent-remote-controller');
    const shim = `#!/bin/sh\n# ${SHIM_MARKER} install.sh.\nexec node '${launcher}' "$@"\n`;
    expect((await uninstallLocations({ keepData: false, yes: true }, { ...base, env: {}, readShim: async () => shim })).prefix).toBe('/h/.local/share/agent-remote-controller');
    expect((await uninstallLocations({ keepData: false, yes: true }, { ...base, env: {} })).prefix).toBeUndefined();
    expect((await uninstallLocations({ keepData: false, yes: true }, { ...base, env: { AGENT_HOST_LAUNCHER: '/src/dist/cli.js' }, readShim: async () => 'exec my-script' })).prefix).toBeUndefined();
  });
  it('defaults the command directory to ~/.local/bin, and honours the option and the installer\'s variable', async () => {
    expect((await uninstallLocations({ keepData: false, yes: true }, { ...base, env: {} })).binDir).toBe('/h/.local/bin');
    expect((await uninstallLocations({ keepData: false, yes: true }, { ...base, env: { AGENT_CONTROLLER_BIN_DIR: '/e/bin' } })).binDir).toBe('/e/bin');
    expect((await uninstallLocations({ keepData: false, yes: true, binDir: '/o/bin' }, { ...base, env: { AGENT_CONTROLLER_BIN_DIR: '/e/bin' } })).binDir).toBe('/o/bin');
  });
  it('uses the Codex home the Host is configured with, else ~/.codex', async () => {
    expect((await uninstallLocations({ keepData: false, yes: true }, { ...base, env: {} })).codexHome).toBe('/h/.codex');
    expect((await uninstallLocations({ keepData: false, yes: true }, { ...base, env: { CODEX_HOME: '/c/home' } })).codexHome).toBe('/c/home');
  });
});

describe('telling the Relay', () => {
  const origin = 'https://relay.example';
  async function relay() {
    const closers: Array<() => void | Promise<void>> = [];
    const broker = createHostBroker({ origin, now: () => 1_700_000_000_000 });
    closers.push(() => broker.close());
    const pairing = await broker.handleRequest(new Request(`${origin}/v1/remote/pairings`, { method: 'POST', body: '{}' }));
    const { key } = await pairing!.json() as { key: string };
    return { broker, key, closers, connect: connectToRelay(broker, closers) };
  }
  it('registers with the saved credential, sends uninstalling and returns the time the Relay recorded', async () => {
    const r = await relay();
    const saved: string[] = [];
    try {
      const result = await tellRelayUninstalled({ connection: { serverUrl: origin, remoteKey: r.key, environment: {} }, installationId: 'machine-1', name: 'Machine',
        onCredential: async credential => { saved.push(credential); }, connect: r.connect });
      expect(result).toEqual({ uninstalledAt: expect.any(Number) });
      expect(r.broker.snapshot().hosts).toEqual([expect.objectContaining({ installationId: 'machine-1', uninstalledAt: result.uninstalledAt })]);
    } finally { for (const close of r.closers.splice(0).reverse()) await close(); }
  });

  it('rejects when the Relay does not answer, so the command can warn and go on', async () => {
    await expect(tellRelayUninstalled({ connection: { serverUrl: origin, remoteKey: 'arc_x', environment: {} }, installationId: 'm', name: 'M', onCredential: async () => undefined, timeoutMs: 20, closeWaitMs: 5,
      connect: () => ({ send() {}, terminate() {}, once() { return undefined; }, on() { return undefined; } }) as never })).rejects.toThrow(/did not answer in time/);
  });
});
