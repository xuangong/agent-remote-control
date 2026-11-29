import { useState } from 'react';
import { Button, Dialog } from '@orchardworks/agent-client-web/primitives';
import { Menu, type MenuEntry } from './Menu.js';
import type { IconName } from './Icon.js';

export interface OverflowAction {
  label: string;
  icon?: IconName;
  disabled?: boolean;
  /** Last in the menu, set apart by a separator, in failure ink. With `confirm`, choosing it asks first. */
  destructive?: boolean;
  confirm?: { title: string; message: string; actionLabel: string };
  onSelect(): void;
}

/**
 * The ⋯ menu of a row, tile or card. Actions keep their order, except that destructive ones go last after a separator; a destructive action
 * with `confirm` opens a dialog (Cancel, then the action in failure ink) and runs only when it is confirmed.
 */
export function OverflowMenu({ label, actions, cancelLabel }: { label: string; actions: readonly OverflowAction[]; cancelLabel: string }) {
  const [asking, setAsking] = useState<OverflowAction>();
  const safe = actions.filter(action => !action.destructive), destructive = actions.filter(action => action.destructive);
  const entry = (action: OverflowAction): MenuEntry => ({
    label: action.label, ...(action.icon ? { icon: action.icon } : {}), ...(action.disabled ? { disabled: true } : {}), ...(action.destructive ? { destructive: true } : {}),
    onSelect: () => (action.confirm ? setAsking(action) : action.onSelect()),
  });
  const items: MenuEntry[] = [...safe.map(entry), ...(safe.length && destructive.length ? [{ kind: 'separator' } as const] : []), ...destructive.map(entry)];
  const close = () => setAsking(undefined);
  return <>
    <Menu label={label} items={items} />
    {asking?.confirm ? <Dialog open title={asking.confirm.title} size="small" onClose={close} footer={<>
      <Button variant="plain" onClick={close}>{cancelLabel}</Button>
      <Button variant="destructive" onClick={() => { const action = asking; close(); action.onSelect(); }}>{asking.confirm.actionLabel}</Button>
    </>}><p className="lab-overflow-confirm">{asking.confirm.message}</p></Dialog> : null}
  </>;
}
