import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, forwardRef, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { Button } from './Button.js';
import { rootClass } from './classes.js';

interface FieldWiring { id: string; describedBy: string | undefined; invalid: boolean; required: boolean }
const FieldContext = createContext<FieldWiring | undefined>(undefined);

/** What a control inside a Field takes from it: its id (the label's target), the hint and error that describe it, and its validity. */
function useWiring(props: { id?: string | undefined; 'aria-describedby'?: string | undefined; required?: boolean | undefined }) {
  const field = useContext(FieldContext);
  const describedBy = [props['aria-describedby'], field?.describedBy].filter(Boolean).join(' ') || undefined;
  return { id: props.id ?? field?.id, 'aria-describedby': describedBy, 'aria-invalid': field?.invalid || undefined, required: props.required ?? (field?.required || undefined) };
}

/**
 * A form field: the label above its control, then a hint, then the error. The control is any control of this file placed inside, and it
 * takes the label's `htmlFor`, `aria-describedby` for the hint and error, `aria-invalid` and `required` from here, so a caller never wires an id.
 * The error is announced (`role="alert"`); the required mark is decoration, as the control itself carries `required`.
 */
export function Field({ label, hint, error, required = false, className, children }: {
  label: ReactNode; hint?: ReactNode; error?: ReactNode; required?: boolean; className?: string; children: ReactNode;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined, errorId = error ? `${id}-error` : undefined;
  const wiring: FieldWiring = { id, describedBy: [hintId, errorId].filter(Boolean).join(' ') || undefined, invalid: Boolean(error), required };
  return <div className={rootClass('orchard-field', className)} data-invalid={error ? '' : undefined}>
    <label className="orchard-field-label" htmlFor={id}>{label}{required ? <span className="orchard-field-required" aria-hidden="true"> *</span> : null}</label>
    <FieldContext.Provider value={wiring}>{children}</FieldContext.Provider>
    {hint ? <p id={hintId} className="orchard-field-hint">{hint}</p> : null}
    {error ? <p id={errorId} className="orchard-field-error" role="alert">{error}</p> : null}
  </div>;
}

type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'prefix' | 'size'>;

/** A single-line text control: a box with its own edge, an optional `prefix` and `suffix` (a currency sign, a unit) inside it, and the input. */
export const TextInput = forwardRef<HTMLInputElement, InputProps & { prefix?: ReactNode; suffix?: ReactNode; boxClassName?: string }>(
  function TextInput({ prefix, suffix, className, boxClassName, type = 'text', ...props }, ref) {
    const wired = useWiring(props);
    return <span className={rootClass('orchard-control', boxClassName)} data-disabled={props.disabled ? '' : undefined} data-invalid={wired['aria-invalid'] ? '' : undefined}>
      {prefix ? <span className="orchard-control-affix" aria-hidden="true">{prefix}</span> : null}
      <input {...props} {...wired} ref={ref} type={type} className={rootClass('orchard-input', className)} />
      {suffix ? <span className="orchard-control-affix" aria-hidden="true">{suffix}</span> : null}
    </span>;
  });

/** A number typed as text, so no spinner and no scroll-wheel change: digits right-aligned in tabular figures, and the numeric keypad on a phone. */
export const NumberInput = forwardRef<HTMLInputElement, InputProps & { integer?: boolean; prefix?: ReactNode; suffix?: ReactNode }>(
  function NumberInput({ integer = false, className, ...props }, ref) {
    return <TextInput {...props} ref={ref} className={rootClass('orchard-input-number', className)} inputMode={integer ? 'numeric' : 'decimal'} autoComplete="off" spellCheck={false} />;
  });

/** An amount of money: a number with its currency sign before it (`$` unless told otherwise) and an optional unit after it. */
export const MoneyInput = forwardRef<HTMLInputElement, InputProps & { currency?: ReactNode; suffix?: ReactNode }>(
  function MoneyInput({ currency = '$', ...props }, ref) {
    return <NumberInput {...props} ref={ref} prefix={currency} />;
  });

/** A multi-line control that grows with its text up to `maxRows`, then scrolls. */
export const TextArea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement> & { maxRows?: number }>(
  function TextArea({ maxRows = 12, className, rows = 3, ...props }, forwarded) {
    const wired = useWiring(props);
    const own = useRef<HTMLTextAreaElement | null>(null);
    const grow = () => {
      const node = own.current;
      if (!node) return;
      const line = parseFloat(getComputedStyle(node).lineHeight) || 20;
      node.style.height = 'auto';
      node.style.height = `${Math.min(node.scrollHeight, line * maxRows + 16)}px`;
    };
    useLayoutEffect(grow, [props.value, maxRows]);
    return <textarea {...props} {...wired} rows={rows} className={rootClass('orchard-textarea', className)} onInput={event => { grow(); props.onInput?.(event); }}
      ref={node => { own.current = node; if (typeof forwarded === 'function') forwarded(node); else if (forwarded) forwarded.current = node; }} />;
  });

/** A native select in the control's box, with the chevron drawn by the box. The platform's picker is kept: it is the right one on a phone. */
export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(
  function Select({ className, children, ...props }, ref) {
    const wired = useWiring(props);
    return <span className="orchard-control orchard-select-box" data-disabled={props.disabled ? '' : undefined} data-invalid={wired['aria-invalid'] ? '' : undefined}>
      <select {...props} {...wired} ref={ref} className={rootClass('orchard-select', className)}>{children}</select>
    </span>;
  });

/** A read-only value with a Copy button beside it: for a webhook URL, a key, a command. The copy confirms in place for a moment. */
export function CopyField({ value, copyLabel, copiedLabel, onCopy, className }: {
  value: string; copyLabel: string; copiedLabel: string; onCopy?: (value: string) => Promise<void> | void; className?: string;
}) {
  const wired = useWiring({});
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try { await (onCopy ? onCopy(value) : navigator.clipboard.writeText(value)); setCopied(true); } catch { setCopied(false); }
  };
  return <span className={rootClass('orchard-copy-field', className)}>
    <span className="orchard-control"><input {...wired} className="orchard-input orchard-input-mono" readOnly value={value} onFocus={event => event.currentTarget.select()} /></span>
    <Button size="small" onClick={() => void copy()} aria-live="polite">{copied ? copiedLabel : copyLabel}</Button>
  </span>;
}

/** A box that is ticked or not, with its label beside it (a line of text, or text with a link). The box keeps the brand accent and a 24 px target. */
export const Checkbox = forwardRef<HTMLInputElement, Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'size'> & { label: ReactNode }>(
  function Checkbox({ label, className, ...props }, ref) {
    const wired = useWiring(props);
    return <label className={rootClass('orchard-checkbox', className)} data-disabled={props.disabled ? '' : undefined}>
      <input {...props} {...wired} ref={ref} type="checkbox" className="orchard-checkbox-box" />
      <span className="orchard-checkbox-label">{label}</span>
    </label>;
  });
