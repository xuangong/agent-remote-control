import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { rootClass } from './classes.js';

export type ButtonVariant = 'primary' | 'secondary' | 'plain' | 'destructive';
export type ButtonSize = 'regular' | 'small';

/**
 * The one button. `primary` is the brand fill with dark ink and belongs once on a surface; `secondary` (the default) is a filled
 * neutral; `plain` is a quiet text button, for a dialog's Cancel; `destructive` is a neutral fill with failure ink. Regular is 36 px
 * high and small 28 px; on a coarse pointer both reach 44 px through their own height. The label never wraps. It never submits a form
 * unless `type="submit"` says so.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: ButtonSize }>(
  function Button({ variant = 'secondary', size = 'regular', className, type = 'button', ...props }, ref) {
    return <button {...props} ref={ref} type={type} className={rootClass('orchard-button', className)} data-variant={variant} data-size={size} />;
  });
