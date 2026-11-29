import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { composeSkillPlugin, syncSkillLibrary } from './skill-library.js';

let root: string, base: string, target: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'skill-library-')); base = join(root, 'package'); target = join(root, 'state', 'skills');
  await mkdir(join(base, '.claude-plugin'), { recursive: true }); await mkdir(join(base, 'skills', 'agent-remote'), { recursive: true });
  await writeFile(join(base, '.claude-plugin', 'plugin.json'), '{"name":"agent-remote"}'); await writeFile(join(base, 'skills', 'agent-remote', 'SKILL.md'), 'Manual v1.');
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
const skill = (name: string, over: Record<string, unknown> = {}) => ({ name, version: 1, description: 'Does a thing.', body: 'Steps.', files: [], ...over });
const folders = async () => (await readdir(join(target, 'skills'))).sort();

describe('the Controller\'s skill plugin', () => {
  it('holds the package\'s own skill and refreshes it from the package at each start, keeping the library folders', async () => {
    await composeSkillPlugin(base, target);
    await syncSkillLibrary(target, [skill('release-notes')]);
    await writeFile(join(base, 'skills', 'agent-remote', 'SKILL.md'), 'Manual v2.');
    await composeSkillPlugin(base, target);
    expect(await readFile(join(target, 'skills', 'agent-remote', 'SKILL.md'), 'utf8')).toBe('Manual v2.');
    expect(await readFile(join(target, '.claude-plugin', 'plugin.json'), 'utf8')).toContain('agent-remote');
    expect(await folders()).toEqual(['agent-remote', 'arc-release-notes']);
  });

  it('writes each library skill as arc-<name> with a marked SKILL.md and its files, and reports whether anything changed', async () => {
    await composeSkillPlugin(base, target);
    const skills = [skill('release-notes', { files: [{ path: 'refs/template.md', content: 'Template.' }] })];
    expect(await syncSkillLibrary(target, skills)).toBe(true);
    const text = await readFile(join(target, 'skills', 'arc-release-notes', 'SKILL.md'), 'utf8');
    expect(text).toContain('name: arc-release-notes');
    expect(text).toContain('arc-managed: true');
    expect(await readFile(join(target, 'skills', 'arc-release-notes', 'refs', 'template.md'), 'utf8')).toBe('Template.');
    expect(await syncSkillLibrary(target, skills)).toBe(false);
  });

  it('removes a deleted skill and a removed file, and nothing else', async () => {
    await composeSkillPlugin(base, target);
    await syncSkillLibrary(target, [skill('one', { files: [{ path: 'a.md', content: 'A' }] }), skill('two')]);
    expect(await syncSkillLibrary(target, [skill('one', { version: 2 })])).toBe(true);
    expect(await folders()).toEqual(['agent-remote', 'arc-one']);
    expect(await readdir(join(target, 'skills', 'arc-one'))).toEqual(['SKILL.md']);
  });

  it('never writes outside its folder, whatever a path says', async () => {
    await composeSkillPlugin(base, target);
    await syncSkillLibrary(target, [skill('one', { files: [{ path: '../../escape.md', content: 'x' }, { path: '/abs.md', content: 'y' }] })]);
    expect(await readdir(join(target, 'skills', 'arc-one'))).toEqual(['SKILL.md']);
    expect(await readdir(join(root, 'state')).then(names => names.sort())).toEqual(['skills']);
  });
});
