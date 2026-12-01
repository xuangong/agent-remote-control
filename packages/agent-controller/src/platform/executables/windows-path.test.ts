import { expect, it } from 'vitest';
import { createRegistryPort, mergeWindowsPath, parseRegistryPath, registryPathMachineKey, registryPathUserKey, windowsPathFromRegistry, type RegistryPort } from './windows-path.js';

const reg = (value: string, type = 'REG_EXPAND_SZ') => `\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    ${type}    ${value}\r\n\r\n`;

it('reads the Path value out of reg query output, for both string types and any key spelling', () => {
  expect(parseRegistryPath(reg('C:\\a;C:\\b'))).toBe('C:\\a;C:\\b');
  expect(parseRegistryPath(reg('C:\\a', 'REG_SZ'))).toBe('C:\\a');
  expect(parseRegistryPath('\r\nHKEY_CURRENT_USER\\Environment\r\n    PATH    REG_EXPAND_SZ    C:\\x\r\n')).toBe('C:\\x');
  expect(parseRegistryPath('ERROR: The system was unable to find the specified registry key or value.')).toBeUndefined();
  expect(parseRegistryPath('')).toBeUndefined();
});

it('merges the process PATH with the machine then user registry PATH, expanding variables and dropping duplicates and quotes', () => {
  const env = { USERPROFILE: 'C:\\Users\\a', SystemRoot: 'C:\\Windows' };
  const merged = mergeWindowsPath('C:\\Windows;C:\\old\\', 'c:\\windows;%SystemRoot%\\System32', '%USERPROFILE%\\.local\\bin;"C:\\old";;C:\\Users\\a\\AppData\\Roaming\\npm', env);
  expect(merged).toBe('C:\\Windows;C:\\old\\;C:\\Windows\\System32;C:\\Users\\a\\.local\\bin;C:\\Users\\a\\AppData\\Roaming\\npm');
});

it('drops a registry entry whose variable is not defined instead of keeping a literal %NAME%', () => {
  expect(mergeWindowsPath('C:\\a', undefined, '%NOPE%\\bin;C:\\b', {})).toBe('C:\\a;C:\\b');
});

const port = (machine?: string, user?: string): RegistryPort => ({ read: async key => key === registryPathMachineKey ? machine : key === registryPathUserKey ? user : undefined });

it('finds a folder the installer added to the registry PATH after the Controller started', async () => {
  const env = { Path: 'C:\\Windows', USERPROFILE: 'C:\\Users\\a' };
  expect(await windowsPathFromRegistry(env, port('C:\\Windows', '%USERPROFILE%\\.local\\bin'))).toBe('C:\\Windows;C:\\Users\\a\\.local\\bin');
});

it('keeps the process PATH when the registry cannot be read', async () => {
  const failing: RegistryPort = { read: async () => { throw new Error('reg.exe missing'); } };
  expect(await windowsPathFromRegistry({ PATH: 'C:\\Windows' }, failing)).toBe('C:\\Windows');
  expect(await windowsPathFromRegistry({ PATH: 'C:\\Windows' }, port(undefined, undefined))).toBe('C:\\Windows');
});

it('queries reg.exe by its full path without a shell, hidden, and reads only the Path value', async () => {
  const calls: Array<{ file: string; args: string[]; options: Record<string, unknown> }> = [];
  const registry = createRegistryPort({ SystemRoot: 'D:\\Win' }, async (file, args, options) => { calls.push({ file, args, options }); return { stdout: reg('C:\\x') }; });
  expect(await registry.read(registryPathUserKey)).toBe('C:\\x');
  expect(calls[0]).toMatchObject({ file: 'D:\\Win\\System32\\reg.exe', args: ['query', 'HKCU\\Environment', '/v', 'Path'], options: { windowsHide: true } });
  expect(calls[0]!.options.shell).toBeUndefined();
  expect(await createRegistryPort({}, async () => { throw Object.assign(new Error('exit 1'), { code: 1 }); }).read(registryPathMachineKey)).toBeUndefined();
});
