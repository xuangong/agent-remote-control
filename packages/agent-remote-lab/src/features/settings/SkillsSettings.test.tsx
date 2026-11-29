import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ChainAction, ChainView, Skill } from '@orchardworks/agent-remote-protocol';
import { render } from '../../test/setup.js';
import { SkillsSettings } from './SkillsSettings.js';

const skill: Skill = { name: 'release-notes', version: 3, description: 'Write release notes.', body: 'Steps.', files: [{ path: 'refs/a.md', content: 'x' }], by: 'Chief', at: 5,
  history: [{ version: 1, description: 'Old.', body: 'First.', files: [], by: 'Chief', at: 1 }, { version: 2, description: 'Old.', body: 'Second.', files: [], at: 3 }] };
const view = (skills: Skill[]): ChainView => ({ chains: [], paused: [], thresholds: {}, names: {}, library: { about: [], skills } });
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const click = (element: Element | null | undefined) => act(async () => { (element as HTMLElement).click(); });
const typeArea = (area: HTMLTextAreaElement, value: string) => act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, value); area.dispatchEvent(new Event('input', { bubbles: true })); });
const button = (container: Element, name: string) => [...container.querySelectorAll('button')].find(item => item.textContent === name);
function setup(skills: Skill[]) {
  const acted: ChainAction[] = [];
  return { acted, client: { list: vi.fn(async () => view(skills)), act: vi.fn(async (action: ChainAction) => { acted.push(action); }) } };
}

describe('Settings > Skills', () => {
  it('lists each skill with its version and author, opens one to read it, and keeps its files when the body is edited', async () => {
    const s = setup([skill]);
    const container = await render(<SkillsSettings baseUrl="/" client={s.client} />);
    await flush();
    expect(container.textContent).toContain('release-notes');
    expect(container.textContent).toContain('Version 3 · Chief');
    await click(button(container, 'Open'));
    expect(container.textContent).toContain('Files: refs/a.md');
    await typeArea(container.querySelector('textarea')!, 'Better steps.');
    await click(button(container, 'Save'));
    expect(s.acted).toEqual([{ action: 'skill_save', name: 'release-notes', description: 'Write release notes.', body: 'Better steps.', files: skill.files }]);
  });

  it('restores an earlier version, newest first, naming the person as the author of an edit', async () => {
    const s = setup([skill]);
    const container = await render(<SkillsSettings baseUrl="/" client={s.client} />);
    await flush();
    await click(button(container, 'Open'));
    const restores = [...container.querySelectorAll('table[aria-label="Earlier versions"] tbody td:first-child .orchard-table-value')].map(item => item.textContent);
    expect(restores).toEqual(['Version 2 · you', 'Version 1 · Chief']);
    await click(button(container, 'Restore version 1'));
    expect(s.acted).toEqual([{ action: 'skill_restore', name: 'release-notes', version: 1 }]);
  });

  it('deletes only after a second press that names the skill', async () => {
    const s = setup([skill]);
    const container = await render(<SkillsSettings baseUrl="/" client={s.client} />);
    await flush();
    await click(button(container, 'Open'));
    await click(button(container, 'Delete'));
    expect(s.acted).toEqual([]);
    await click(button(container, 'Delete release-notes for every bot'));
    expect(s.acted).toEqual([{ action: 'skill_delete', name: 'release-notes' }]);
  });

  it('says when there are none', async () => {
    const container = await render(<SkillsSettings baseUrl="/" client={setup([]).client} />);
    await flush();
    expect(container.textContent).toContain('No skills yet.');
  });
});
