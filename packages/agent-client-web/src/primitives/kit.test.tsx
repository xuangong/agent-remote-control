// @vitest-environment jsdom
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { render, rerender } from '../test/setup.js';
import { Badge } from './Badge.js';
import { Button } from './Button.js';
import { DataTable } from './DataTable.js';
import { Dialog } from './Dialog.js';
import { ActivityGroup, Disclosure } from './Disclosure.js';
import { EmptyState } from './EmptyState.js';
import { SaveBar } from './FormActions.js';
import { Notice } from './Notice.js';
import { PinnedBanner } from './PinnedBanner.js';
import { Section } from './Section.js';
import { Skeleton } from './Skeleton.js';
import { Stat, StatStrip } from './Stat.js';

const click = (node: Element | null) => act(async () => (node as HTMLElement).click());

it('renders a button that never submits a form unless asked, in one of four variants and two sizes', async () => {
  const onSubmit = vi.fn((event: { preventDefault(): void }) => event.preventDefault());
  const container = await render(<form onSubmit={onSubmit}><Button variant="primary">Save</Button><Button variant="destructive" size="small" type="submit">Delete</Button></form>);
  const [save, remove] = [...container.querySelectorAll('button')];
  expect([save!.dataset.variant, save!.dataset.size, remove!.dataset.variant, remove!.dataset.size]).toEqual(['primary', 'regular', 'destructive', 'small']);
  await click(save!);
  expect(onSubmit).not.toHaveBeenCalled();
  await click(remove!);
  expect(onSubmit).toHaveBeenCalledOnce();
});

it('keeps Save disabled until the form changed, shows Discard with the change and confirms once saved', async () => {
  const onSave = vi.fn(), onDiscard = vi.fn();
  const labels = { saveLabel: 'Save', savedLabel: 'Saved', discardLabel: 'Discard' };
  const bar = (props: { dirty: boolean; saved?: boolean; saving?: boolean }) => <SaveBar {...props} {...labels} onSave={onSave} onDiscard={onDiscard} />;
  const container = await render(bar({ dirty: false }));
  const save = () => [...container.querySelectorAll('button')].find(button => button.textContent === 'Save')!;
  expect(save().disabled).toBe(true);
  expect(container.textContent).not.toContain('Discard');
  await rerender(container, bar({ dirty: true }));
  expect(save().disabled).toBe(false);
  await click(container.querySelector('[data-variant="plain"]'));
  expect(onDiscard).toHaveBeenCalledOnce();
  await click(save());
  expect(onSave).toHaveBeenCalledOnce();
  await rerender(container, bar({ dirty: true, saving: true }));
  expect(save().disabled).toBe(true);
  await rerender(container, bar({ dirty: false, saved: true }));
  expect(container.querySelector('[role="status"]')?.textContent).toBe('Saved');
  await rerender(container, bar({ dirty: true, saved: true }));
  expect(container.querySelector('[role="status"]')?.textContent).toBe('');
});

it('names a section by its title and nests its description and content', async () => {
  const container = await render(<Section title="Budget" description="Limits start nothing new." actions={<Button>Reset</Button>} elevation="card"><p>Body</p></Section>);
  const section = container.querySelector('section')!;
  expect(section.getAttribute('aria-labelledby')).toBe(container.querySelector('h3')!.id);
  expect(section.dataset.elevation).toBe('card');
  expect(container.querySelector('.orchard-section-description')?.textContent).toBe('Limits start nothing new.');
  expect(container.querySelector('.orchard-section-actions button')?.textContent).toBe('Reset');
});

it('lays stats out as a definition list with the caption read with its figure', async () => {
  const container = await render(<StatStrip label="Today"><Stat label="Spent" value="$5.40" /><Stat label="Runs" value="7" hint="3 skipped" /></StatStrip>);
  expect(container.querySelector('dl')?.getAttribute('aria-label')).toBe('Today');
  expect([...container.querySelectorAll('dt')].map(node => node.textContent)).toEqual(['Spent', 'Runs']);
  expect([...container.querySelectorAll('.orchard-stat-value')].map(node => node.textContent)).toEqual(['$5.40', '7']);
});

it('gives a badge its text as its name, and an icon-only form that keeps it', async () => {
  const container = await render(<><Badge tone="brand" label="Primary" collapse /><Badge label="Idle" iconOnly icon={<i />} /></>);
  const [primary, idle] = [...container.querySelectorAll<HTMLElement>('.orchard-badge')];
  expect([primary!.dataset.tone, primary!.title, primary!.hasAttribute('data-collapse')]).toEqual(['brand', 'Primary', true]);
  expect(idle!.hasAttribute('data-icon-only')).toBe(true);
  expect(idle!.querySelector('.orchard-badge-label')?.textContent).toBe('Idle');
});

it('renders a table with explicit roles, labels for the card form and numeric columns marked', async () => {
  type Price = { model: string; input: number };
  const rows: Price[] = [{ model: 'claude-haiku-4-5', input: 1 }, { model: 'my-local-model', input: 0.25 }];
  const container = await render(<DataTable caption="Prices" rows={rows} rowKey={row => row.model} actionsLabel="Actions"
    columns={[{ key: 'model', header: 'Model' }, { key: 'input', header: 'Input', numeric: true, render: row => `$${row.input}` }]}
    rowActions={row => <Button size="small">{`Remove ${row.model}`}</Button>} />);
  const table = container.querySelector('table')!;
  expect(table.getAttribute('aria-label')).toBe('Prices');
  expect(container.querySelector('.orchard-table-wrap')?.getAttribute('data-collapse')).toBe('cards');
  expect([...container.querySelectorAll('th')].map(node => node.textContent)).toEqual(['Model', 'Input', 'Actions']);
  const first = container.querySelector('tbody tr')!;
  expect([...first.querySelectorAll('td')].map(cell => [cell.getAttribute('data-label'), cell.querySelector('.orchard-table-label')?.textContent ?? null, cell.querySelector('.orchard-table-value')?.textContent ?? cell.textContent])).toEqual([['Model', 'Model', 'claude-haiku-4-5'], ['Input', 'Input', '$1'], [null, null, 'Remove claude-haiku-4-5']]);
  expect([...first.querySelectorAll('.orchard-table-label')].every(label => label.getAttribute('aria-hidden') === 'true')).toBe(true);
  expect(first.querySelector('td[data-numeric] .orchard-table-value')?.textContent).toBe('$1');
  expect(container.querySelectorAll('tbody tr')).toHaveLength(2);
});

it('opens and closes a disclosure, controlled or not, and folds activity under a count', async () => {
  const onToggle = vi.fn();
  const container = await render(<><Disclosure summary="Details" onToggle={onToggle}><p>More</p></Disclosure>
    <ActivityGroup summary="Updates" count={4}><li>Routine ran</li><li>Standing instructions updated</li></ActivityGroup></>);
  const [details, activity] = [...container.querySelectorAll('button')];
  expect(details!.getAttribute('aria-expanded')).toBe('false');
  expect(container.textContent).not.toContain('More');
  await click(details!);
  expect(details!.getAttribute('aria-expanded')).toBe('true');
  expect(container.textContent).toContain('More');
  expect(onToggle).toHaveBeenCalledWith(true);
  expect(container.querySelector('.orchard-activity-count')?.textContent).toBe('4');
  expect(container.textContent).not.toContain('Routine ran');
  await click(activity!);
  expect([...container.querySelectorAll('.orchard-activity-lines li')].map(node => node.textContent)).toEqual(['Routine ran', 'Standing instructions updated']);
});

it('keeps a pinned banner in flow, with a toggle that names its state and a body only while expanded', async () => {
  const onToggle = vi.fn();
  const banner = (expanded: boolean) => <PinnedBanner title="Team page" summary="Updated 5m ago" expanded={expanded} onToggle={onToggle} expandLabel="Show page" collapseLabel="Hide page"><p>Page</p></PinnedBanner>;
  const container = await render(banner(false));
  const toggle = () => container.querySelector('button')!;
  expect([toggle().textContent, toggle().getAttribute('aria-expanded')]).toEqual(['Show page', 'false']);
  expect(container.querySelector('[role="region"]')).toBeNull();
  await click(toggle());
  expect(onToggle).toHaveBeenCalledWith(true);
  await rerender(container, banner(true));
  expect([toggle().textContent, toggle().getAttribute('aria-expanded')]).toEqual(['Hide page', 'true']);
  expect(container.querySelector('[role="region"]')?.id).toBe(toggle().getAttribute('aria-controls'));
});

it('shows an empty state with one action, and a notice announced by its tone', async () => {
  const container = await render(<><EmptyState icon={<i />} title="No chats yet" description="Start one from Assistants." action={<Button variant="primary">New chat</Button>} />
    <Notice tone="info">Saved</Notice><Notice tone="warning" title="Notifications are blocked">Allow them in the browser.</Notice><Notice tone="danger">Could not save</Notice></>);
  expect(container.querySelector('.orchard-empty-title')?.textContent).toBe('No chats yet');
  expect(container.querySelectorAll('.orchard-empty button')).toHaveLength(1);
  expect([...container.querySelectorAll('.orchard-notice')].map(node => [(node as HTMLElement).dataset.tone, node.getAttribute('role')])).toEqual([['info', 'status'], ['warning', 'status'], ['danger', 'alert']]);
});

it('draws the shape of what is loading and hides it from assistive technology', async () => {
  const container = await render(<><Skeleton lines={3} /><Skeleton height={80} /></>);
  expect(container.querySelectorAll('.orchard-skeleton-lines .orchard-skeleton')).toHaveLength(3);
  expect(container.querySelectorAll('[data-last]')).toHaveLength(1);
  expect(container.querySelectorAll('[aria-hidden="true"]')).toHaveLength(2);
  expect(container.querySelector<HTMLElement>('[data-block]')?.style.height).toBe('80px');
});

// jsdom has no modal dialogs.
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute('open', ''); } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute('open'); } });
});

it('shows a dialog with the same header, body and footer, named by its title, and closes through Close and Escape', async () => {
  const onClose = vi.fn();
  const container = await render(<Dialog open title="New assistant" onClose={onClose} footer={<><Button variant="plain">Cancel</Button><Button variant="primary">Start</Button></>}><p>Name it.</p></Dialog>);
  const dialog = container.querySelector('dialog')!;
  expect(dialog.open).toBe(true);
  expect(dialog.getAttribute('aria-labelledby')).toBe(dialog.querySelector('h2')!.id);
  expect(dialog.querySelector('footer')?.textContent).toBe('CancelStart');
  expect(dialog.querySelector('.orchard-dialog-body')?.textContent).toBe('Name it.');
  await click(dialog.querySelector('.orchard-sheet-close'));
  expect(onClose).toHaveBeenCalledTimes(1);
  await act(async () => { dialog.dispatchEvent(new Event('cancel', { cancelable: true })); });
  expect(onClose).toHaveBeenCalledTimes(2);
});
