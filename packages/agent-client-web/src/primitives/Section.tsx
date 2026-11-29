import { useId, type ReactNode } from 'react';
import { rootClass } from './classes.js';

/**
 * A titled block: the title in one fixed style, an optional line of help under it, the actions of the block beside the title, then the
 * content, spaced by the layout tokens (title to content, between fields). The block is `flat` on its parent, or a `card` with a
 * hairline edge and the card inset; there is no third level, heavier shadows belong to menus and dialogs.
 */
export function Section({ title, description, actions, level = 3, elevation = 'flat', className, children }: {
  title?: ReactNode; description?: ReactNode; actions?: ReactNode; level?: 2 | 3 | 4; elevation?: 'flat' | 'card'; className?: string; children?: ReactNode;
}) {
  const heading = useId();
  const Heading = `h${level}` as 'h3';
  return <section className={rootClass('orchard-section', className)} data-elevation={elevation} aria-labelledby={title ? heading : undefined}>
    {title || actions ? <header className="orchard-section-header">
      {title ? <Heading id={heading} className="orchard-section-title">{title}</Heading> : <span />}
      {actions ? <div className="orchard-section-actions">{actions}</div> : null}
    </header> : null}
    {description ? <p className="orchard-section-description">{description}</p> : null}
    {children ? <div className="orchard-section-body">{children}</div> : null}
  </section>;
}
