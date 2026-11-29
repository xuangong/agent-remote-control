import type { ReactNode } from 'react';
import { rootClass } from './classes.js';

/** What a list or page shows when it has nothing: an icon, a title, one line of why or what to do, and one action. Never shown while loading: use Skeleton. */
export function EmptyState({ icon, title, description, action, className }: {
  icon?: ReactNode; title: ReactNode; description?: ReactNode; action?: ReactNode; className?: string;
}) {
  return <div className={rootClass('orchard-empty', className)}>
    {icon ? <span className="orchard-empty-icon" aria-hidden="true">{icon}</span> : null}
    <p className="orchard-empty-title">{title}</p>
    {description ? <p className="orchard-empty-description">{description}</p> : null}
    {action ? <div className="orchard-empty-action">{action}</div> : null}
  </div>;
}
