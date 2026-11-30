import { posix, win32 } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatPlan, formatReport, planUninstall, prefixFromLauncher, reportFailed, runUninstall, SHIM_MARKER, type OwnedProcess, type UninstallLocations, type UninstallPlatform, type UninstallPorts } from './uninstall.js';

/** A file system in memory: paths with their contents; a directory is any prefix of a path. */
function memoryFiles(paths: Record<string, string>, sep: '/' | '\\') {
  const files = new Map(Object.entries(paths));
  const below = (directory: string) => [...files.keys()].filter(path => path.startsWith(directory + sep));
  return {
    files,
    removed: [] as string[],
    unremovable: new Set<string>(),
    port(this: { removed: string[]; unremovable: Set<string> }): UninstallPorts['fs'] {
      return {
        exists: async path => files.has(path) || below(path).length > 0,
        read: async path => files.get(path),
        list: async directory => [...new Set(below(directory).map(path => path.slice(directory.length + 1).split(sep)[0]!))],
        remove: async path => {
          if (this.unremovable.has(path)) throw new Error('EBUSY: resource busy or locked');
          this.removed.push(path); files.delete(path); for (const child of below(path)) files.delete(child);
        },
        removeIfEmpty: async directory => { if (below(directory).length || files.has(directory)) return false; this.removed.push(directory); return true; },
      };
    },
  };
}

interface World { locations: UninstallLocations; ports: UninstallPorts; calls: string[]; files: ReturnType<typeof memoryFiles> }

function world(platform: UninstallPlatform, options: { relay?: 'ok' | 'unreachable' | 'unpaired'; controllerPid?: number; stopFails?: boolean; owned?: OwnedProcess[]; extra?: Record<string, string>; prefix?: boolean } = {}): World {
  const win = platform === 'win32', sep = win ? '\\' : '/', at = win ? win32 : posix;
  const home = win ? 'C:\\Users\\me' : platform === 'darwin' ? '/Users/me' : '/home/me';
  const stateDir = at.join(home, '.agent-remote-control', 'agent-host');
  const prefix = win ? 'C:\\Users\\me\\AppData\\Local\\agent-remote-controller' : at.join(home, '.local/share/agent-remote-controller');
  const binDir = win ? at.join(prefix, 'bin') : at.join(home, '.local/bin');
  const codexHome = at.join(home, '.codex');
  const launcher = at.join(prefix, 'packages', '0.3.19-abc', 'node_modules/@orchardworks/agent-remote-controller/dist/launcher.js');
  const autostart = platform === 'darwin' ? at.join(home, 'Library/LaunchAgents/org.agent-remote-control.0123456789abcdef.plist')
    : platform === 'linux' ? at.join(home, '.config/systemd/user/agent-remote-controller-0123456789abcdef.service')
      : 'C:\\Users\\me\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\agent-remote-controller-0123456789abcdef.vbs';
  const shim = win ? {
    [at.join(binDir, 'agent-remote-controller.cjs')]: `// ${SHIM_MARKER} install.ps1.\nconst settings = ${JSON.stringify({ launcher, state: stateDir })};`,
    [at.join(binDir, 'agent-remote-controller.cmd')]: '@echo off\r\n"node" "%~dp0agent-remote-controller.cjs" %*\r\n',
    [at.join(binDir, 'agent-remote-controller.ps1')]: "& 'node' 'C:\\bin\\agent-remote-controller.cjs' @args\r\n",
  } : { [at.join(binDir, 'agent-remote-controller')]: `#!/bin/sh\n# ${SHIM_MARKER} install.sh.\nAGENT_HOST_STATE_DIR='${stateDir}'\nexec node '${launcher}' "$@"\n` };
  const files = memoryFiles({
    [autostart]: '<plist/>', ...shim,
    [at.join(stateDir, 'connection.json')]: '{}', [at.join(stateDir, 'daemon.json')]: '{}', [at.join(stateDir, 'agent-host.log')]: 'log',
    [at.join(prefix, 'packages', '0.3.19-abc', 'package.json')]: '{}', [at.join(prefix, 'native', 'node_modules', '.bin', 'codex')]: '#',
    [at.join(codexHome, 'config.toml')]: 'model = "x"', [at.join(codexHome, 'sessions', 'a.jsonl')]: '{}',
    [at.join(codexHome, 'skills', 'agent-remote', 'SKILL.md')]: '---\nname: agent-remote\n---\n',
    [at.join(codexHome, 'skills', 'arc-notes', 'SKILL.md')]: '---\nname: arc-notes\nmetadata:\n  arc-managed: true\n---\n',
    [at.join(codexHome, 'skills', 'arc-mine', 'SKILL.md')]: '---\nname: arc-mine\n---\nMine.\n',
    [at.join(home, '.claude', 'settings.json')]: '{}',
    ...options.extra,
  }, sep);
  const calls: string[] = [];
  const locations: UninstallLocations = { platform, stateDir, binDir, ...(options.prefix === false ? {} : { prefix }), codexHome };
  const ports: UninstallPorts = {
    fs: files.port(),
    autostart: { files: async () => [autostart], disable: async () => { calls.push('autostart.disable'); files.files.delete(autostart); } },
    controller: { pid: async () => options.controllerPid ?? 4242, stop: async () => { calls.push('controller.stop'); if (options.stopFails) throw new Error('did not exit'); } },
    owned: { list: async () => options.owned ?? [], stop: async process => { calls.push(`owned.stop ${process.pid}`); } },
    skills: async () => ({ written: [at.join(codexHome, 'skills', 'agent-remote'), at.join(codexHome, 'skills', 'arc-notes')], foreign: [at.join(codexHome, 'skills', 'arc-mine')] }),
    relay: {
      server: async () => options.relay === 'unpaired' ? undefined : 'https://relay.example',
      notify: async () => { calls.push('relay.notify'); if (options.relay === 'unreachable') throw new Error('connect ECONNREFUSED'); return { uninstalledAt: 1_700_000_000_000 }; },
    },
  };
  return { locations, ports, calls, files };
}

describe('the uninstall plan and run', () => {
  describe.each([
    ['darwin', ['/Users/me/Library/LaunchAgents/org.agent-remote-control.0123456789abcdef.plist']],
    ['linux', ['/home/me/.config/systemd/user/agent-remote-controller-0123456789abcdef.service']],
    ['win32', ['C:\\Users\\me\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\agent-remote-controller-0123456789abcdef.vbs']],
  ] as const)('on %s', (platform, autostartFiles) => {
    it('plans the macOS, Linux and Windows locations, removes exactly them and keeps the person\'s own', async () => {
      const w = world(platform), win = platform === 'win32', at = win ? win32 : posix;
      const plan = await planUninstall(w.locations, { keepData: false }, w.ports);
      const paths = (id: string) => plan.steps.find(step => step.id === id)?.paths;
      const { stateDir, binDir, prefix, codexHome } = w.locations;
      expect(plan.steps.map(step => step.id)).toEqual(['autostart', 'controller', 'relay', 'skills', 'shim', 'runtime', 'state']);
      expect(paths('autostart')).toEqual(autostartFiles);
      expect(paths('skills')).toEqual([at.join(codexHome, 'skills', 'agent-remote'), at.join(codexHome, 'skills', 'arc-notes')]);
      expect(paths('shim')).toEqual(win ? ['agent-remote-controller.cjs', 'agent-remote-controller.cmd', 'agent-remote-controller.ps1'].map(name => at.join(binDir, name)) : [at.join(binDir, 'agent-remote-controller')]);
      expect(paths('runtime')).toEqual([at.join(prefix!, 'packages'), at.join(prefix!, 'native')]);
      expect(paths('state')).toEqual([stateDir]);
      const report = await runUninstall(plan, w.ports);
      expect(reportFailed(report)).toBe(false);
      expect(w.files.removed.filter(path => !path.endsWith('.agent-remote-control') && path !== prefix)).toEqual([
        at.join(codexHome, 'skills', 'agent-remote'), at.join(codexHome, 'skills', 'arc-notes'), ...paths('shim')!, ...paths('runtime')!, stateDir]);
      // What the person owns is untouched: Codex sessions and configuration, a skill folder they wrote, Claude.
      const left = [...w.files.files.keys()];
      expect(left).toContain(at.join(codexHome, 'config.toml'));
      expect(left).toContain(at.join(codexHome, 'sessions', 'a.jsonl'));
      expect(left).toContain(at.join(codexHome, 'skills', 'arc-mine', 'SKILL.md'));
      expect(left.some(path => path.includes('.claude'))).toBe(true);
      expect(left.some(path => path.startsWith(stateDir))).toBe(false);
      expect(report.left).toContain(at.join(codexHome, 'skills', 'arc-mine'));
    });
  });

  it('lists only locations that exist', async () => {
    const w = world('linux', { controllerPid: undefined, prefix: false });
    w.ports.controller.pid = async () => undefined;
    w.ports.autostart!.files = async () => ['/home/me/.config/systemd/user/never-installed.service'];
    w.ports.skills = async () => ({ written: [], foreign: [] });
    w.files.files.delete('/home/me/.local/bin/agent-remote-controller');
    const plan = await planUninstall(w.locations, { keepData: false }, w.ports);
    expect(plan.steps.map(step => step.id)).toEqual(['autostart', 'relay', 'state']);
    expect(plan.steps[0]!.paths).toEqual([]);
    expect(formatPlan(plan)).not.toContain('never-installed');
  });

  it('keeps the state directory with --keep-data, still turns autostart off and tells the Relay', async () => {
    const w = world('darwin');
    const plan = await planUninstall(w.locations, { keepData: true }, w.ports);
    expect(plan.steps.map(step => step.id)).not.toContain('state');
    expect(plan.kept[0]!.paths).toEqual([w.locations.stateDir]);
    const report = await runUninstall(plan, w.ports);
    expect(w.calls).toEqual(['autostart.disable', 'controller.stop', 'relay.notify']);
    expect(w.files.removed).not.toContain(w.locations.stateDir);
    expect(w.files.files.has('/Users/me/.agent-remote-control/agent-host/connection.json')).toBe(true);
    expect(report.left).toContain(w.locations.stateDir);
  });

  it('stops first and keeps everything when the Controller does not stop', async () => {
    const w = world('linux', { stopFails: true });
    const report = await runUninstall(await planUninstall(w.locations, { keepData: false }, w.ports), w.ports);
    expect(w.calls).toEqual(['autostart.disable', 'controller.stop']);
    expect(w.files.removed).toEqual([]);
    expect(reportFailed(report)).toBe(true);
    expect(report.failures[0]).toContain('The Controller could not be stopped: did not exit');
    expect(report.left).toContain(w.locations.stateDir);
  });

  it('tells the Relay after the Controller stopped and before any file goes', async () => {
    const w = world('linux');
    const order: string[] = [];
    const remove = w.ports.fs.remove;
    w.ports.fs.remove = async path => { order.push('remove'); await remove(path); };
    const notify = w.ports.relay.notify;
    w.ports.relay.notify = async () => { order.push('notify'); return notify(); };
    const report = await runUninstall(await planUninstall(w.locations, { keepData: false }, w.ports), w.ports);
    expect(w.calls.slice(0, 3)).toEqual(['autostart.disable', 'controller.stop', 'relay.notify']);
    expect(order[0]).toBe('notify');
    expect(report.relayRecordedAt).toBe(1_700_000_000_000);
  });

  it('warns and continues when the Relay cannot be told, saying the website will show the computer as offline', async () => {
    const w = world('linux', { relay: 'unreachable' });
    const report = await runUninstall(await planUninstall(w.locations, { keepData: false }, w.ports), w.ports);
    expect(reportFailed(report)).toBe(false);
    expect(report.warnings).toEqual([expect.stringContaining('offline, not uninstalled')]);
    expect(report.warnings[0]).toContain('ECONNREFUSED');
    expect(w.files.removed).toContain(w.locations.stateDir);
    expect(formatReport(report)).toContain('Warning: The Relay was not told');
  });

  it('does not contact the Relay of a computer that was never paired', async () => {
    const w = world('linux', { relay: 'unpaired' });
    await runUninstall(await planUninstall(w.locations, { keepData: false }, w.ports), w.ports);
    expect(w.calls).not.toContain('relay.notify');
  });

  it('stops only recorded processes and names what it left', async () => {
    const owned: OwnedProcess[] = [{ label: 'OpenCode server', pid: 777, kind: 'opencode-server' }];
    const w = world('darwin', { owned });
    const plan = await planUninstall(w.locations, { keepData: false }, w.ports);
    expect(plan.steps.find(step => step.id === 'owned')!.processes).toEqual(owned);
    expect(plan.kept.map(item => item.title)).toContain('A shared Codex daemon, which native Codex owns and the Controller does not record');
    await runUninstall(plan, w.ports);
    expect(w.calls).toEqual(['autostart.disable', 'controller.stop', 'owned.stop 777', 'relay.notify']);
  });

  it('leaves a command that is not ours, or was made for another installation', async () => {
    const stranger = world('linux', { extra: { '/home/me/.local/bin/agent-remote-controller': '#!/bin/sh\nexec my-own-script\n' } });
    expect((await planUninstall(stranger.locations, { keepData: false }, stranger.ports)).steps.map(step => step.id)).not.toContain('shim');
    const other = world('linux', { extra: { '/home/me/.local/bin/agent-remote-controller': `#!/bin/sh\n# ${SHIM_MARKER} install.sh.\nAGENT_HOST_STATE_DIR='/srv/other-state'\nexec node '/opt/other/packages/1.0.0-x/node_modules/@orchardworks/agent-remote-controller/dist/launcher.js'\n` } });
    expect((await planUninstall(other.locations, { keepData: false }, other.ports)).steps.map(step => step.id)).not.toContain('shim');
  });

  it('takes the prefix only from the launcher, the option or the shim, never a default', async () => {
    expect(prefixFromLauncher('/home/me/.local/share/agent-remote-controller/packages/0.3.19-abc/node_modules/@orchardworks/agent-remote-controller/dist/launcher.js')).toBe('/home/me/.local/share/agent-remote-controller');
    expect(prefixFromLauncher('C:\\Users\\me\\AppData\\Local\\agent-remote-controller\\packages\\0.3.19-abc\\node_modules\\@orchardworks\\agent-remote-controller\\dist\\launcher.js')).toBe('C:\\Users\\me\\AppData\\Local\\agent-remote-controller');
    expect(prefixFromLauncher('/work/agent-remote-control/packages/agent-controller/dist/cli.js')).toBeUndefined();
    expect(prefixFromLauncher(undefined)).toBeUndefined();
    const w = world('linux', { prefix: false });
    const plan = await planUninstall(w.locations, { keepData: false }, w.ports);
    expect(plan.steps.map(step => step.id)).not.toContain('runtime');
    expect(w.files.files.has('/home/me/.local/share/agent-remote-controller/packages/0.3.19-abc/package.json')).toBe(true);
  });

  it('reports a file it could not delete and fails, as Windows does for the running launcher', async () => {
    const w = world('win32');
    const prefix = w.locations.prefix!;
    w.files.unremovable.add(win32.join(prefix, 'packages'));
    const report = await runUninstall(await planUninstall(w.locations, { keepData: false }, w.ports), w.ports);
    expect(reportFailed(report)).toBe(true);
    expect(report.failures).toEqual([`Could not remove ${win32.join(prefix, 'packages')}: EBUSY: resource busy or locked`]);
    expect(report.left).toContain(win32.join(prefix, 'packages'));
    expect(report.removed).toContain(w.locations.stateDir);
  });

  it('changes nothing when the plan is only made', async () => {
    const w = world('darwin');
    const before = [...w.files.files.keys()];
    const plan = await planUninstall(w.locations, { keepData: false }, w.ports);
    expect(formatPlan(plan)).toContain('Tell the Relay at https://relay.example');
    expect([...w.files.files.keys()]).toEqual(before);
    expect(w.calls).toEqual([]);
  });

  it('removes the directories the installer made around what went, when they are empty', async () => {
    const w = world('linux');
    await runUninstall(await planUninstall(w.locations, { keepData: false }, w.ports), w.ports);
    expect(w.files.removed).toEqual(expect.arrayContaining(['/home/me/.local/share/agent-remote-controller', '/home/me/.agent-remote-control']));
  });
});
