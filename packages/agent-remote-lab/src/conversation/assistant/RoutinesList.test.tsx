// @vitest-environment jsdom
import { act } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { MISSING_MAIN_REPORT, type Routine } from '@orchardworks/agent-remote-protocol';
import { render } from '../../test/setup.js';
import { RoutinesList, specOf, type RoutinesChoice, type RoutineSpec } from './RoutinesList.js';

// jsdom has no modal dialogs.
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute('open', ''); } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute('open'); } });
});
const T = Date.parse('2026-11-30T10:00:00Z');
const routine = (extra: Partial<Routine> = {}): Routine => ({ id: 'r1', name: 'Morning check', schedule: { kind: 'weekdays', days: [1, 2, 3, 4, 5], time: '08:30' }, by: 'bot', anchor: 0, dueAt: T + 3_600_000, runCount: 2,
  runs: [{ n: 1, trigger: 'schedule', dueAt: T - 86_400_000, state: 'done', usd: 0.0421, followOn: { turns: 0, tokens: 0, usd: 0 } }, { n: 2, trigger: 'schedule', dueAt: T - 3_600_000, state: 'skipped', reason: 'budget' }], ...extra });
function choice(routines: Routine[], extra: Partial<RoutinesChoice> = {}) {
  const saved: RoutineSpec[] = [], paused: Array<[string, boolean]> = [], removed: string[] = [], tested: string[] = [];
  const value: RoutinesChoice = { routines, zone: 'UTC', save: async spec => { saved.push(spec); return undefined; }, pause: async (name, flag) => { paused.push([name, flag]); }, remove: async name => { removed.push(name); }, test: async name => { tested.push(name); }, ...extra };
  return { value, saved, paused, removed, tested };
}
const click = (element: Element | null | undefined) => act(async () => { (element as HTMLElement).click(); });
const type = (input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => act(async () => {
  const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
});
const button = (container: Element, label: string) => [...container.querySelectorAll('button')].find(item => item.textContent === label);
/** Opens a row's ⋯ menu and returns its entries, in the order they are shown. */
const openMenu = async (row: Element) => { await click(row.querySelector('button[aria-haspopup="menu"]')); return [...[...document.querySelectorAll('[role="menu"]')].at(-1)!.querySelectorAll('[role="menuitem"], [role="separator"]')]; };
const entry = (label: string) => [...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent === label);
const choose = async (row: Element, label: string) => { await openMenu(row); await click(entry(label)); };
const field = (form: Element, label: string) => [...form.querySelectorAll('label')].find(item => item.textContent!.startsWith(label) && !item.closest('button'))!;
const control = (form: Element, label: string) => { const id = field(form, label).getAttribute('for'); return document.getElementById(id!) as HTMLInputElement; };

describe('a bot\'s routines in its details', () => {
  it('shows a card for each routine: name and status, one line of schedule and next run, one line for the last run, and says when there are none', async () => {
    const container = await render(<RoutinesList choice={choice([routine(), routine({ id: 'r2', name: 'work', work: true, by: 'system', schedule: { kind: 'quiet', minutes: 5 }, runs: [], paused: true })]).value} />);
    const rows = [...container.querySelectorAll('li[data-routine]')];
    expect(rows.map(row => row.getAttribute('data-routine'))).toEqual(['Morning check', 'work']);
    expect(rows[0]!.querySelector('.lab-routine-name')!.textContent).toBe('Morning check');
    expect(rows[0]!.querySelector('.orchard-badge')!.textContent).toBe('Active');
    expect(rows[1]!.querySelector('.orchard-badge')!.textContent).toBe('Paused');
    expect(rows[0]!.querySelector('.lab-routine-when')!.textContent).toContain('Weekdays at 08:30');
    const last = rows[0]!.querySelector('.lab-routine-last')!.textContent!;
    expect(last).toContain('Run 2 ·');
    expect(last).toContain('skipped: over budget');
    expect(rows[0]!.querySelector('.lab-routine-last .lab-routine-dot')!.getAttribute('data-tone')).toBe('warning');
    // Who set it, the model and what a run costs are the history's, not three more lines on every card.
    expect(rows[0]!.textContent).not.toContain('Set by the bot');
    const empty = await render(<RoutinesList choice={choice([]).value} />);
    expect(empty.textContent).toContain('No routines yet');
    expect(empty.textContent).toContain('A routine gives this bot work');
  });
  it('shows the work routine with how often it looks, the outcome and cost of each run, and what it cost today and this month', async () => {
    const day = (offset: number) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);
    const work = routine({ id: 'w', name: 'work', work: true, by: 'system', schedule: { kind: 'quiet', minutes: 40 }, dueAt: Date.now() + 40 * 60_000,
      usage: [{ day: day(0), usd: 0.0123, tokens: 20_000, runs: 2 }],
      runs: [{ n: 1, trigger: 'schedule', dueAt: T, state: 'skipped', outcome: 'skipped', reason: 'no signal' },
        { n: 2, trigger: 'schedule', dueAt: T + 1, state: 'done', outcome: 'triage', usd: 0.0021, followOn: { turns: 0, tokens: 0, usd: 0 } }, { n: 3, trigger: 'schedule', dueAt: T + 2, state: 'done', outcome: 'woke', usd: 0.5, followOn: { turns: 0, tokens: 0, usd: 0 } }] });
    const container = await render(<RoutinesList choice={choice([work]).value} />);
    const row = container.querySelector('li[data-routine="work"]')!;
    expect(row.querySelector('.lab-routine-when')!.textContent).toContain('Looks every 40 min while nothing changes');
    expect(row.querySelector('[data-work-cost]')!.textContent).toBe('Cost: today ≈ $0.012 · this month ≈ $0.012');
    expect(row.querySelector('.lab-routine-last')!.textContent).toContain('woke the bot');
    await choose(row, 'History');
    const lines = [...row.querySelectorAll('.lab-routine-history li')].map(item => item.textContent);
    expect(lines[0]).toContain('woke the bot · ≈ $0.50');
    expect(lines[1]).toContain('checked, nothing needed · ≈ $0.002');
    expect(lines[2]).toContain('skipped: nothing to look at');
  });
  it('shows the daily cap beside the work routine\'s cost, warns near it, and warns when no cap is set (2026-12-10: $4.5k in a day with none)', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const work = (usd: number) => routine({ id: 'w', name: 'work', work: true, by: 'system', schedule: { kind: 'quiet', minutes: 5 }, usage: [{ day: today, usd, tokens: 1, runs: 1 }], runs: [] });
    const capped = await render(<RoutinesList choice={choice([work(2)], { dayCap: 20 }).value} />);
    const cap = capped.querySelector('[data-work-cap]')!;
    expect(cap.textContent).toBe('Daily cap for this bot\'s unattended work: ≈ $20');
    expect(cap.getAttribute('data-tone')).toBe('neutral');
    const near = await render(<RoutinesList choice={choice([work(17)], { dayCap: 20 }).value} />);
    expect(near.querySelector('[data-work-cap]')!.getAttribute('data-tone')).toBe('warning');
    const none = await render(<RoutinesList choice={choice([work(2)]).value} />);
    expect(none.querySelector('[data-work-cap]')!.textContent).toBe('No daily cap: unattended work is not limited (set one under Unattended work)');
    expect(none.querySelector('[data-work-cap]')!.getAttribute('data-tone')).toBe('warning');
  });
  it('shows what each routine spent today against its own daily cap, warns near it, and lets the person change the work routine\'s cap (W34)', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const work = routine({ id: 'w', name: 'work', work: true, by: 'system', schedule: { kind: 'quiet', minutes: 5 }, usage: [{ day: today, usd: 4.2, tokens: 1, runs: 3 }], runs: [] });
    const summary = routine({ id: 's', name: 'Summary', maxUsdPerDay: 2, usage: [{ day: today, usd: 0.3, tokens: 1, runs: 2 }] });
    const caps: Array<number | undefined> = [];
    const container = await render(<RoutinesList choice={choice([work, summary], { setWorkCap: async usd => { caps.push(usd); } }).value} />);
    const line = (name: string) => container.querySelector(`li[data-routine="${name}"] [data-routine-cap]`)!;
    expect(line('work').textContent).toBe('Today ≈ $4.20 of ≈ $5.00 a day Change');
    expect(line('work').getAttribute('data-tone')).toBe('warning');
    expect(line('Summary').textContent).toBe('Today ≈ $0.30 of ≈ $2.00 a day');
    expect(line('Summary').getAttribute('data-tone')).toBe('neutral');
    await click(button(line('work'), 'Change'));
    const form = container.querySelector('.lab-routine-cap-form')!;
    await type(form.querySelector('input')!, '12');
    await click(button(form, 'Save'));
    expect(caps).toEqual([12]);
  });
  it('saves a routine\'s daily ≈$ cap from its form', () => {
    expect(specOf({ name: 'Summary', kind: 'every', minutes: '60', time: '', days: [], at: '', prompt: '', model: '', maxRuns: '', maxUsd: '2.5', writable: false, source: 'webhook', on: 'both', branches: '', workflows: '' }, 'UTC'))
      .toEqual({ name: 'Summary', schedule: { kind: 'every', minutes: 60 }, maxUsdPerDay: 2.5 });
  });
  it('names the model each run used and why, with what was skipped, in the history of a run', async () => {
    const work = routine({ id: 'w', name: 'work', work: true, by: 'system', schedule: { kind: 'quiet', minutes: 10 }, dueAt: Date.now() + 60_000, runs: [
      { n: 1, trigger: 'schedule', dueAt: T, state: 'done', outcome: 'triage', model: 'gpt-5-mini', modelSource: 'account' },
      { n: 2, trigger: 'schedule', dueAt: T + 1, state: 'done', outcome: 'triage', model: 'gpt-5-codex', modelSource: 'automatic', flags: ['bot model not listed'] },
      { n: 3, trigger: 'schedule', dueAt: T + 2, state: 'running', outcome: 'triage', modelSource: 'fallback', flags: ['no priced model'] }] });
    const container = await render(<RoutinesList choice={choice([work]).value} />);
    const row = container.querySelector('li[data-routine="work"]')!;
    await choose(row, 'History');
    const lines = [...row.querySelectorAll('.lab-routine-history li')].map(item => item.textContent);
    expect(lines[0]).toContain('own model (no priced model) · no priced model');
    expect(lines[1]).toContain('gpt-5-codex (cheapest priced) · bot model not listed');
    expect(lines[2]).toContain('gpt-5-mini (account setting)');
  });
  it('warns on the work routine\'s row, and on a webhook routine that names no model, when no priced light model exists for the provider', async () => {
    const work = routine({ id: 'w', name: 'work', work: true, by: 'system', schedule: { kind: 'quiet', minutes: 10 }, runs: [] });
    const hook = routine({ id: 'h', name: 'Deploy failed', schedule: { kind: 'event' }, runs: [] }), named = routine({ id: 'n', name: 'Named', schedule: { kind: 'event' }, model: 'gpt-5', runs: [] });
    const warning = 'No priced light model for Codex. Triage skips this check. Reviews and event routines use gpt-5. Add a price or choose a model.';
    const container = await render(<RoutinesList choice={choice([work, hook, named, routine({ id: 'p', name: 'Plain' })], { backgroundWarning: warning }).value} />);
    const rows = (name: string) => container.querySelector(`li[data-routine="${name}"]`)!.querySelector('[data-background-warning]');
    expect(rows('work')!.textContent).toBe(warning);
    expect(rows('Deploy failed')!.textContent).toBe(warning);
    expect(rows('Named')).toBeNull();
    expect(rows('Plain')).toBeNull();
    const quiet = await render(<RoutinesList choice={choice([work]).value} />);
    expect(quiet.querySelector('[data-background-warning]')).toBeNull();
  });
  it('says the work routine is idle once every item is finished', async () => {
    const container = await render(<RoutinesList choice={choice([routine({ id: 'w', name: 'work', work: true, by: 'system', schedule: { kind: 'quiet', minutes: 5 }, runs: [] })].map(item => { const { dueAt: _due, ...rest } = item; return rest; })).value} />);
    expect(container.querySelector('li[data-routine="work"] .lab-routine-when')!.textContent).toContain('Idle: no open items');
  });
  it('shows one Run test button on a card and keeps every other action in the ⋯ menu, with Delete last', async () => {
    const hook = { hookUrl: (token: string) => `https://relay.test/${token}`, rotateHook: async () => ({ token: 'x' }) };
    const shown = async (extra: Partial<Routine>, withHook = false) => {
      const container = await render(<RoutinesList choice={choice([routine(extra)], withHook ? hook : {}).value} />);
      const row = container.querySelector('li[data-routine]')!;
      expect([...row.querySelectorAll('button')].map(item => item.getAttribute('aria-haspopup') ? 'menu' : item.textContent)).toEqual(['Run test', 'menu']);
      return (await openMenu(row)).map(item => item.getAttribute('role') === 'separator' ? '---' : item.textContent);
    };
    expect(await shown({})).toEqual(['Pause', 'History', 'Edit', '---', 'Delete']);
    // The automatic routine cannot be edited or deleted, only paused and read.
    expect(await shown({ work: true, by: 'system', schedule: { kind: 'quiet', minutes: 5 }, runs: [] })).toEqual(['Pause', 'History']);
    expect(await shown({ schedule: { kind: 'event' }, runs: [] }, true)).toEqual(['Pause', 'History', 'Edit', 'New address', '---', 'Delete']);
  });
  it('tests, pauses and resumes a routine, opens its history, and deletes only after the person confirms', async () => {
    const c = choice([routine(), routine({ id: 'r3', name: 'Held', paused: true })]);
    const container = await render(<RoutinesList choice={c.value} />);
    const [first, second] = [...container.querySelectorAll('li[data-routine]')] as [HTMLElement, HTMLElement];
    await click(button(first, 'Run test')); await choose(first, 'Pause'); await choose(second, 'Resume');
    expect(c.tested).toEqual(['Morning check']); expect(c.paused).toEqual([['Morning check', true], ['Held', false]]);
    await choose(first, 'Delete');
    expect(c.removed).toEqual([]);
    const dialog = document.querySelector('dialog')!;
    expect(dialog.querySelector('h2')!.textContent).toBe('Delete “Morning check”?');
    await click([...dialog.querySelectorAll('footer button')].find(item => item.textContent === 'Cancel'));
    expect(c.removed).toEqual([]);
    await choose(first, 'Delete');
    await click([...document.querySelectorAll('dialog footer button')].find(item => item.textContent === 'Delete'));
    expect(c.removed).toEqual(['Morning check']);
    await choose(first, 'History');
    const history = first.querySelector('[role="region"]')!;
    expect(history.textContent).toContain('Set by the bot');
    expect(history.textContent).toContain('About ≈ $0.042 a run');
    expect([...history.querySelectorAll('ol li')].map(item => item.textContent)).toEqual([expect.stringContaining('Run 2'), expect.stringContaining('Run 1')]);
  });
  it('says why nothing starts when the account holds unattended work, and when an action did not go through', async () => {
    const held = await render(<RoutinesList choice={choice([routine()], { hold: 'budget' }).value} />);
    expect(held.querySelector('li[data-routine]')!.textContent).toContain('Over budget until the period ends');
    const failing = choice([routine()], { pause: async () => { throw new Error('No.'); } });
    const container = await render(<RoutinesList choice={failing.value} />);
    await choose(container.querySelector('li[data-routine]')!, 'Pause');
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('That did not work. Try again.');
  });
  it('makes a new routine from the form: weekdays with chosen days and a time, a prompt and a model; and edits one without renaming it', async () => {
    const c = choice([routine()]);
    const container = await render(<RoutinesList choice={c.value} />);
    await click(button(container, 'New routine'));
    const form = container.querySelector('form')!;
    expect(form.textContent).toContain('A routine runs without anyone watching');
    expect(button(form, 'Save')!.disabled).toBe(true);
    await type(control(form, 'Name'), 'Standup'); await type(control(form, 'When') as unknown as HTMLSelectElement, 'weekdays');
    await type(control(form, 'Time'), '09:15'); await click(button(form, 'Sat')); await click(button(form, 'Fri'));
    await type(control(form, 'What to do'), 'Summarise yesterday.'); await type(control(form, 'Model'), 'claude-haiku-4-5'); await type(control(form, 'Runs a day'), '2');
    await click(button(form, 'Save'));
    expect(c.saved).toEqual([{ name: 'Standup', schedule: { kind: 'weekdays', days: [1, 2, 3, 4, 6], time: '09:15' }, prompt: 'Summarise yesterday.', model: 'claude-haiku-4-5', maxRunsPerDay: 2 }]);
    const edit = await render(<RoutinesList choice={c.value} />);
    await choose(edit.querySelector('li[data-routine]')!, 'Edit');
    const editForm = edit.querySelector('form')!;
    expect(control(editForm, 'Name').value).toBe('Morning check');
    expect(control(editForm, 'Name').disabled).toBe(true);
    await type(control(editForm, 'Time'), '07:45');
    await click(button(editForm, 'Save'));
    expect(c.saved.at(-1)).toMatchObject({ name: 'Morning check', schedule: { kind: 'weekdays', days: [1, 2, 3, 4, 5], time: '07:45' } });
  });
});

describe('a bot\'s model and pause in the routines', () => {
  it('preselects Luna only for a new Codex routine and submits the person’s choice', async () => {
    const c = choice([routine()], { providerId: 'codex', models: ['gpt-6', 'gpt-6-luna'].map(value => ({ value, label: value })) });
    const container = await render(<RoutinesList choice={c.value} />);
    await click(button(container, 'New routine'));
    const form = container.querySelector('form')!;
    const model = control(form, 'Model');
    expect(model.value).toBe('gpt-6-luna');
    await type(control(form, 'Name'), 'Progress');
    await type(model, 'gpt-6');
    await click(button(form, 'Save'));
    expect(c.saved[0]?.model).toBe('gpt-6');
    await choose(container.querySelector('li[data-routine]')!, 'Edit');
    expect(control(container.querySelector('form')!, 'Model').value).toBe('');
  });
  it('offers the models the provider lists in the form, keeps one the list no longer has, and saves the chosen one', async () => {
    const c = choice([routine({ model: 'retired-model' })], { models: [{ value: 'default', label: 'Default' }, { value: 'haiku', label: 'Haiku' }] });
    const container = await render(<RoutinesList choice={c.value} />);
    await choose(container.querySelector('li[data-routine]')!, 'Edit');
    const model = control(container.querySelector('form')!, 'Model') as unknown as HTMLSelectElement;
    expect([...model.options].map(option => option.value)).toEqual(['', 'default', 'haiku', 'retired-model']);
    await type(model, 'haiku');
    await click(button(container.querySelector('form')!, 'Save'));
    expect(c.saved.at(-1)).toMatchObject({ name: 'Morning check', model: 'haiku' });
  });
});

describe('creating every kind of routine from the form', () => {
  const hookUrl = (token: string) => `https://relay.test/hooks/ns/${token}`;
  it('makes each schedule kind: every, daily, weekdays, once, quiet and a webhook, with its own fields', async () => {
    const c = choice([], { hookUrl });
    const container = await render(<RoutinesList choice={c.value} />);
    const make = async (name: string, kind: string, fill: (form: HTMLFormElement, field: (label: string) => HTMLInputElement) => Promise<void>) => {
      await click(button(container, 'New routine'));
      const form = container.querySelector('form')!;
      const field = (label: string) => control(form, label);
      await type(field('Name'), name); await type(field('When') as unknown as HTMLSelectElement, kind);
      await fill(form, field);
      await click(button(form, 'Save'));
    };
    await make('A', 'every', async (_, field) => { await type(field('Minutes'), '15'); });
    await make('B', 'daily', async (_, field) => { await type(field('Time'), '07:30'); });
    await make('C', 'weekdays', async (_, field) => { await type(field('Time'), '18:00'); });
    await make('D', 'once', async (_, field) => { await type(field('Date and time'), '2026-12-24T10:00'); });
    await make('E', 'quiet', async (_, field) => { await type(field('Minutes'), '45'); });
    await make('F', 'event', async () => {});
    expect(c.saved.map(spec => spec.schedule)).toEqual([{ kind: 'every', minutes: 15 }, { kind: 'daily', time: '07:30' }, { kind: 'weekdays', days: [1, 2, 3, 4, 5], time: '18:00' },
      { kind: 'once', at: Date.parse('2026-12-24T10:00:00Z') }, { kind: 'quiet', minutes: 45 }, { kind: 'event' }]);
  });
  it('offers the webhook only where the Relay has a public address, warns before saving one, and lets the person allow changes', async () => {
    const without = await render(<RoutinesList choice={choice([]).value} />);
    await click(button(without, 'New routine'));
    expect([...without.querySelectorAll('form select option')].map(option => option.textContent)).not.toContain('When a webhook is called');
    const c = choice([], { hookUrl: token => `https://relay.test/hooks/ns/${token}` });
    const container = await render(<RoutinesList choice={c.value} />);
    await click(button(container, 'New routine'));
    const form = container.querySelector('form')!;
    await type(control(form, 'When') as unknown as HTMLSelectElement, 'event');
    expect(form.querySelector('[role="status"]')!.textContent).toContain('full permissions');
    expect(form.querySelector('[role="status"]')!.textContent).toContain('read-only');
    await type(control(form, 'Name'), 'Deploy failed');
    await click([...form.querySelectorAll('[role="switch"]')].find(item => item.textContent!.includes('change files')));
    await click(button(form, 'Save'));
    expect(c.saved).toEqual([{ name: 'Deploy failed', schedule: { kind: 'event' }, workspace: 'same' }]);
  });
  it('shows a new webhook address once with Copy, and a new one after Rotate, and says how many events wait', async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { written.push(text); } } });
    const hook = routine({ id: 'h', name: 'Deploy failed', schedule: { kind: 'event' }, events: ['a', 'b'], runs: [] });
    const c = choice([hook], { hookUrl: token => `https://relay.test/hooks/ns/${token}`, rotateHook: async () => ({ token: 'abc.def' }) });
    const container = await render(<RoutinesList choice={c.value} />);
    expect(container.textContent).toContain('Anyone with its address can start this');
    expect(container.textContent).toContain('2 events waiting');
    expect(container.querySelector('.lab-routine-address')).toBeNull();
    await choose(container.querySelector('li[data-routine]')!, 'New address');
    const address = container.querySelector('.lab-routine-address')!;
    expect(address.querySelector('input')!.value).toBe('https://relay.test/hooks/ns/abc.def');
    expect(address.querySelector('input')!.readOnly).toBe(true);
    expect(address.getAttribute('aria-label')).toBe('Webhook address');
    await click(button(address, 'Copy'));
    expect(written).toEqual(['https://relay.test/hooks/ns/abc.def']);
    expect(address.textContent).toContain('Copied');
  });
});

describe('an event routine\'s source (coordination gaps design 6)', () => {
  it('makes a GitHub routine on finished Actions runs of named branches and workflows, and a signed webhook', async () => {
    const c = choice([], { hookUrl: token => `https://relay.test/hooks/ns/${token}` });
    const container = await render(<RoutinesList choice={c.value} />);
    await click(button(container, 'New routine'));
    let form = container.querySelector('form')!;
    await type(control(form, 'Name'), 'CI');
    await type(control(form, 'When') as unknown as HTMLSelectElement, 'event');
    await type(control(form, 'Started by') as unknown as HTMLSelectElement, 'github');
    await type(control(form, 'GitHub events') as unknown as HTMLSelectElement, 'workflow_run');
    await type(control(form, 'Branches'), 'main, release/*');
    await type(control(form, 'Workflows'), 'CI');
    await click(button(form, 'Save'));
    await click(button(container, 'New routine'));
    form = container.querySelector('form')!;
    await type(control(form, 'Name'), 'Alerts');
    await type(control(form, 'When') as unknown as HTMLSelectElement, 'event');
    await type(control(form, 'Started by') as unknown as HTMLSelectElement, 'signed');
    await click(button(form, 'Save'));
    expect(c.saved.map(spec => spec.schedule)).toEqual([{ kind: 'event', source: 'github', on: ['workflow_run'], branches: ['main', 'release/*'], workflows: ['CI'] }, { kind: 'event', signed: true }]);
  });
  it('shows the signing secret once beside the address, with how GitHub takes it', async () => {
    const hook = routine({ id: 'h', name: 'CI', schedule: { kind: 'event', source: 'github' }, runs: [] });
    const c = choice([hook], { hookUrl: token => `https://relay.test/hooks/ns/${token}`, rotateHook: async () => ({ token: 'abc.def', signing: 'sig-secret' }) });
    const container = await render(<RoutinesList choice={c.value} />);
    await choose(container.querySelector('li[data-routine]')!, 'New address');
    const inputs = [...container.querySelectorAll('.lab-routine-address input')].map(input => (input as HTMLInputElement).value);
    expect(inputs).toEqual(['https://relay.test/hooks/ns/abc.def', 'sig-secret']);
    expect(container.textContent).toContain('Secret in the repository\'s settings on GitHub');
  });
});

describe('the form\'s schedule', () => {
  const draft = (extra: Record<string, unknown>) => ({ name: 'A', kind: 'every', minutes: '30', time: '09:00', days: [1], at: '', prompt: '', model: '', maxRuns: '', source: 'webhook', on: 'both', branches: '', workflows: '', ...extra }) as Parameters<typeof specOf>[0];
  it('takes only what the Relay would take, and reads a once time in the person\'s zone', () => {
    expect(specOf(draft({}), 'UTC')).toEqual({ name: 'A', schedule: { kind: 'every', minutes: 30 } });
    expect(specOf(draft({ minutes: '4' }), 'UTC')).toBeUndefined();
    expect(specOf(draft({ kind: 'quiet', minutes: '1' }), 'UTC')).toEqual({ name: 'A', schedule: { kind: 'quiet', minutes: 1 } });
    expect(specOf(draft({ name: ' ' }), 'UTC')).toBeUndefined();
    expect(specOf(draft({ kind: 'weekdays', days: [] }), 'UTC')).toBeUndefined();
    expect(specOf(draft({ kind: 'once', at: '2026-12-04T09:00' }), 'Asia/Tokyo')).toEqual({ name: 'A', schedule: { kind: 'once', at: Date.parse('2026-12-04T00:00:00Z') } });
    expect(specOf(draft({ kind: 'once', at: '' }), 'UTC')).toBeUndefined();
  });
});

it('shows the communication summary and allows a model change without giving the report a prompt', async () => {
  const report = routine({ id: 'communication', name: 'Communication report', by: 'system', model: 'gpt-6-luna',
    schedule: { kind: 'every', minutes: 1440 }, carry: { run: 1, at: T, summary: 'Three delegations.' } });
  const c = choice([report], { providerId: 'codex', models: [{ value: 'gpt-6', label: 'GPT-6' }] });
  const container = await render(<RoutinesList choice={c.value} />);
  expect(container.textContent).toContain('Three delegations.');
  await choose(container.querySelector('li[data-routine]')!, 'Edit');
  const form = container.querySelector('form')!;
  expect(form.querySelector('textarea')).toBeNull();
  await type(form.querySelector('select')!, 'gpt-6');
  await click(button(form, 'Save'));
  expect(c.saved[0]).toMatchObject({ model: 'gpt-6', schedule: report.schedule });
});

it('keeps the missing receipt visible above later skips without opening history', async () => {
  const runs: Routine['runs'] = [
    { n: 1, trigger: 'schedule', dueAt: T, state: 'running', chain: 'c_0123456789abcdef', reason: MISSING_MAIN_REPORT },
    { n: 2, trigger: 'schedule', dueAt: T + 600_000, state: 'skipped', reason: 'overlap' },
  ];
  const container = await render(<RoutinesList choice={choice([routine({ runs })]).value} />);
  expect(container.querySelector('.lab-routine-warning[role=status]')?.textContent).toContain('c_0123456789abcdef');
  expect(container.querySelector('.lab-routine-last')?.textContent).toContain('Run 2');
  expect(container.querySelector('.lab-routine-foot button')?.hasAttribute('disabled')).toBe(true);
});
