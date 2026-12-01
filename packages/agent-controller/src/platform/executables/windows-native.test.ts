import { expect, it } from 'vitest';
import { resolveWindowsNativeExecutable, type WindowsFiles } from './windows-native.js';

const files = (...present: string[]): WindowsFiles => ({ isFile: path => present.some(entry => entry.toLowerCase() === path.toLowerCase()) });
const codex = '@openai/codex/bin/codex.js';

it('finds an .exe in a PATH folder, whichever way the Windows PATH key is spelled', () => {
  expect(resolveWindowsNativeExecutable('claude', 'x/cli.js', { Path: 'C:\\Windows;C:\\Users\\a\\.local\\bin' }, files('C:\\Users\\a\\.local\\bin\\claude.exe'))).toBe('C:\\Users\\a\\.local\\bin\\claude.exe');
});

it('maps an npm .cmd shim to the JavaScript entry beside it, or under .bin', () => {
  const entry = 'C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js';
  expect(resolveWindowsNativeExecutable('codex', codex, { PATH: 'C:\\Users\\a\\AppData\\Roaming\\npm' }, files('C:\\Users\\a\\AppData\\Roaming\\npm\\codex.cmd', entry))).toBe(entry);
  const local = 'C:\\proj\\node_modules\\@openai\\codex\\bin\\codex.js';
  expect(resolveWindowsNativeExecutable('codex', codex, { PATH: 'C:\\proj\\node_modules\\.bin' }, files('C:\\proj\\node_modules\\.bin\\codex.cmd', local))).toBe(local);
});

it('says a shim whose npm package is missing is shim_entry_missing, naming the shim', () => {
  const run = () => resolveWindowsNativeExecutable('codex', codex, { PATH: 'C:\\npm' }, files('C:\\npm\\codex.cmd'));
  expect(run).toThrowError(expect.objectContaining({ code: 'shim_entry_missing', message: expect.stringContaining('C:\\npm\\codex.cmd') }));
});

it('says a command on no PATH folder is not_found with the number of folders searched', () => {
  const run = () => resolveWindowsNativeExecutable('claude', 'x/cli.js', { Path: 'C:\\a;C:\\b;;C:\\c' }, files());
  expect(run).toThrowError(expect.objectContaining({ code: 'not_found', data: { searched: 3 }, message: "claude was not found on the Controller's PATH (3 folders searched)." }));
});

it('resolves an absolute path without searching PATH and reports a missing one as not_found at that path', () => {
  expect(resolveWindowsNativeExecutable('D:\\tools\\claude.exe', 'x/cli.js', {}, files('D:\\tools\\claude.exe'))).toBe('D:\\tools\\claude.exe');
  expect(() => resolveWindowsNativeExecutable('D:\\tools\\claude.exe', 'x/cli.js', {}, files())).toThrowError(expect.objectContaining({ code: 'not_found', data: {} }));
});
