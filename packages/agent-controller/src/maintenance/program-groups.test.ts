import { describe, expect, it } from 'vitest';
import { groupPrograms, isSamplingCommand, programKey, programName } from './program-groups.js';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const HELPER = '/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/1/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer)';
const row = (pid: number, command: string) => ({ pid, ppid: 1, cpu: 0, memory: 10, command });

describe('program names', () => {
  it('is the outermost app bundle on macOS, so every helper of an app is the app', () => {
    expect(programName(CHROME, 'darwin')).toBe('Google Chrome');
    expect(programName(HELPER, 'darwin')).toBe('Google Chrome');
    expect(programName('/System/Applications/Utilities/Activity Monitor.app/Contents/MacOS/Activity Monitor', 'darwin')).toBe('Activity Monitor');
  });
  it('is the executable name without its directory or extension elsewhere', () => {
    expect(programName('/usr/libexec/WindowServer', 'darwin')).toBe('WindowServer');
    expect(programName('chrome', 'linux')).toBe('chrome');
    expect(programName('chrome.exe', 'win32')).toBe('chrome');
    expect(programName('C:\\Program Files\\Slack\\slack.exe', 'win32')).toBe('slack');
  });
  it('holds nothing but the name: a path of a person\'s work outside a bundle never reaches it', () => {
    expect(programName('/Users/alice/secret-project/bin/tool', 'darwin')).toBe('tool');
    expect(programName('/Users/alice/secret-project/bin/tool', 'darwin')).not.toMatch(/alice|secret/);
  });
});

describe('groups', () => {
  it('puts the processes of one app in one group with their count, in one pass', () => {
    const groups = groupPrograms([row(1, CHROME), row(2, HELPER), row(3, HELPER), row(4, '/usr/libexec/WindowServer')], 'darwin');
    expect(groups.map(group => [group.name, group.rows.length])).toEqual([['Google Chrome', 3], ['WindowServer', 1]]);
  });
  it('gives a group a stable key that tells a helper of the Controller from another program of the same name', () => {
    expect(programKey('node', 'other')).toBe(programKey('node', 'other'));
    expect(programKey('node', 'other')).not.toBe(programKey('node', 'helper'));
    expect(programKey('node', 'other')).toMatch(/^a[0-9a-f]{8}$/);
  });
  it('knows the commands that measure the machine', () => {
    for (const command of ['/bin/ps', '/usr/bin/vm_stat', '/usr/sbin/sysctl', 'powershell.exe', 'ps']) expect(isSamplingCommand(command)).toBe(true);
    expect(isSamplingCommand('/usr/bin/psql')).toBe(false);
  });
});
