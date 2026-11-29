// @vitest-environment jsdom
import { act, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { render } from '../test/setup.js';
import { CopyField, Field, MoneyInput, NumberInput, Select, TextArea, TextInput } from './Field.js';

afterEach(() => vi.useRealTimers());

it('wires the label, the hint and the error to the control inside the field', async () => {
  const container = await render(<Field label="Per day" hint="Leave empty for no limit." error="Must be a number" required><TextInput defaultValue="5" /></Field>);
  const input = container.querySelector('input')!;
  const label = container.querySelector('label')!;
  expect(label.htmlFor).toBe(input.id);
  expect(input.id).not.toBe('');
  expect(input.required).toBe(true);
  expect(input.getAttribute('aria-invalid')).toBe('true');
  const described = input.getAttribute('aria-describedby')!.split(' ').map(id => container.querySelector(`[id="${id}"]`)?.textContent);
  expect(described).toEqual(['Leave empty for no limit.', 'Must be a number']);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Must be a number');
  // The required mark is decoration: the control itself carries `required`.
  expect(label.querySelector('[aria-hidden="true"]')?.textContent.trim()).toBe('*');
});

it('leaves a control valid and undescribed when the field has no hint or error', async () => {
  const container = await render(<Field label="Name"><TextInput /></Field>);
  const input = container.querySelector('input')!;
  expect(input.getAttribute('aria-invalid')).toBeNull();
  expect(input.getAttribute('aria-describedby')).toBeNull();
  expect(input.required).toBe(false);
});

it('keeps two fields apart: each label belongs to its own control', async () => {
  const container = await render(<><Field label="One"><TextInput /></Field><Field label="Two"><Select><option>a</option></Select></Field></>);
  const [one, two] = [...container.querySelectorAll('label')];
  expect(one!.htmlFor).not.toBe(two!.htmlFor);
  expect(container.querySelector(`select[id="${two!.htmlFor}"]`)).not.toBeNull();
});

it('types a number as text with the right keypad, and shows the currency before an amount', async () => {
  const container = await render(<><NumberInput integer aria-label="Runs" /><NumberInput aria-label="Share" suffix="%" /><MoneyInput aria-label="Budget" suffix="/ day" /></>);
  const [runs, share, budget] = [...container.querySelectorAll('input')];
  expect([runs!.type, runs!.inputMode, share!.inputMode, budget!.inputMode]).toEqual(['text', 'numeric', 'decimal', 'decimal']);
  expect(budget!.className).toContain('orchard-input-number');
  expect([...container.querySelectorAll('.orchard-control-affix')].map(node => node.textContent)).toEqual(['%', '$', '/ day']);
});

it('grows a text area with its text, up to its row limit', async () => {
  const line = 20;
  const heights = [10, 70, 400];
  let at = 0;
  Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', { configurable: true, get: () => heights[at]! });
  const view = window.getComputedStyle;
  vi.spyOn(window, 'getComputedStyle').mockImplementation(node => ({ ...view(node), lineHeight: `${line}px` }) as CSSStyleDeclaration);
  function Harness() { const [value, set] = useState('a'); return <TextArea aria-label="Notes" maxRows={5} value={value} onChange={event => set(event.target.value)} />; }
  const container = await render(<Harness />);
  const area = container.querySelector('textarea')!;
  expect(area.style.height).toBe('10px');
  at = 1;
  await act(async () => { area.value = 'a\nb\nc'; area.dispatchEvent(new Event('input', { bubbles: true })); });
  expect(area.style.height).toBe('70px');
  at = 2;
  await act(async () => { area.dispatchEvent(new Event('input', { bubbles: true })); });
  // Five rows of 20 px plus the vertical padding, then it scrolls.
  expect(area.style.height).toBe('116px');
  vi.restoreAllMocks();
});

it('copies the value, confirms for a moment, and reports a refused copy without confirming', async () => {
  vi.useFakeTimers();
  const copy = vi.fn(async (_value: string) => undefined);
  const container = await render(<Field label="Webhook"><CopyField value="https://example.test/hook/abc" copyLabel="Copy" copiedLabel="Copied" onCopy={copy} /></Field>);
  const input = container.querySelector('input')!;
  const button = container.querySelector('button')!;
  expect(input.readOnly).toBe(true);
  expect(container.querySelector('label')!.htmlFor).toBe(input.id);
  await act(async () => { button.click(); });
  expect(copy).toHaveBeenCalledWith('https://example.test/hook/abc');
  expect(button.textContent).toBe('Copied');
  await act(async () => { vi.advanceTimersByTime(1700); });
  expect(button.textContent).toBe('Copy');
  copy.mockRejectedValueOnce(new Error('blocked'));
  await act(async () => { button.click(); });
  expect(button.textContent).toBe('Copy');
});
