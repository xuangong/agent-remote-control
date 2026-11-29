import { Button } from './Button.js';
import { rootClass } from './classes.js';

/**
 * The actions of a form that saves: Save is the one primary button and stays disabled until something changed; Discard appears with the
 * change; once saved, "Saved" confirms in place (announced politely) until the next change. On a phone the bar sticks to the bottom of a
 * long form. `saving` keeps Save disabled while the request runs. The owner holds `dirty` and `saved`; the labels come from the caller's
 * language.
 */
export function SaveBar({ dirty, saving = false, saved = false, onSave, onDiscard, saveLabel, savedLabel, discardLabel, className }: {
  dirty: boolean; saving?: boolean; saved?: boolean; onSave(): void; onDiscard?: () => void;
  saveLabel: string; savedLabel: string; discardLabel: string; className?: string;
}) {
  return <div className={rootClass('orchard-save-bar', className)} role="group" data-dirty={dirty ? '' : undefined}>
    <span className="orchard-save-status" role="status">{saved && !dirty ? savedLabel : ''}</span>
    {dirty && onDiscard ? <Button variant="plain" onClick={onDiscard} disabled={saving}>{discardLabel}</Button> : null}
    <Button variant="primary" onClick={onSave} disabled={!dirty || saving}>{saveLabel}</Button>
  </div>;
}
