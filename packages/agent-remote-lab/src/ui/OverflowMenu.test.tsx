// @vitest-environment jsdom
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from '../test/setup.js';
import { OverflowMenu } from './OverflowMenu.js';

// jsdom has no modal dialogs.
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute('open', ''); } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute('open'); } });
});

const labels = () => [...document.querySelectorAll('[role="menuitem"], [role="separator"]')].map(node => node.getAttribute('role') === 'separator' ? '---' : node.textContent);

async function open(actions: Parameters<typeof OverflowMenu>[0]['actions']) {
  const container = await render(<OverflowMenu label="Routine actions" cancelLabel="Cancel" actions={actions} />);
  await act(async () => container.querySelector('button')!.click());
  return container;
}

it('puts destructive actions last, set apart by a separator, whatever order they were given in', async () => {
  await open([{ label: 'Delete', destructive: true, onSelect: vi.fn() }, { label: 'Pause', onSelect: vi.fn() }, { label: 'Run now', onSelect: vi.fn() }]);
  expect(labels()).toEqual(['Pause', 'Run now', '---', 'Delete']);
});

it('runs a plain action at once and a confirmed destructive one only after the dialog agrees', async () => {
  const pause = vi.fn(), remove = vi.fn();
  await open([{ label: 'Pause', onSelect: pause }, { label: 'Delete', destructive: true, onSelect: remove,
    confirm: { title: 'Delete routine?', message: 'Its history goes too.', actionLabel: 'Delete routine' } }]);
  await act(async () => (document.querySelectorAll('[role="menuitem"]')[0] as HTMLElement).click());
  expect(pause).toHaveBeenCalledOnce();
  await act(async () => document.querySelector('button')!.click());
  await act(async () => (document.querySelectorAll('[role="menuitem"]')[1] as HTMLElement).click());
  expect(remove).not.toHaveBeenCalled();
  const dialog = document.querySelector('dialog')!;
  expect(dialog.querySelector('h2')?.textContent).toBe('Delete routine?');
  expect(dialog.querySelector('.lab-overflow-confirm')?.textContent).toBe('Its history goes too.');
  await act(async () => [...dialog.querySelectorAll('footer button')].find(button => button.textContent === 'Cancel')!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  expect(remove).not.toHaveBeenCalled();
  expect(document.querySelector('dialog')).toBeNull();
  await act(async () => document.querySelector('button')!.click());
  await act(async () => (document.querySelectorAll('[role="menuitem"]')[1] as HTMLElement).click());
  await act(async () => [...document.querySelectorAll('footer button')].find(button => button.textContent === 'Delete routine')!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  expect(remove).toHaveBeenCalledOnce();
});
