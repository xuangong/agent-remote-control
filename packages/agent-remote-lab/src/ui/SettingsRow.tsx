import type { ReactNode } from 'react';
import { Card, Toggle } from '@orchardworks/agent-client-web/primitives';
import './settings-row.css';

/** The column a settings page lays its sections in: one gap between sections, the same everywhere. */
export function SettingsLayout({ children }: { children: ReactNode }) {
  return <div className="lab-settings-layout">{children}</div>;
}

/** The title of a block of settings, 13 px secondary, outside the card it names and aligned with the card's inset. */
export function SettingsGroupTitle({ children }: { children: ReactNode }) {
  return <h3 className="lab-setting-section-title">{children}</h3>;
}

/** A titled set of settings on one card, as the mockup groups them. Every child of the card starts on the card's inset (`data-inset`). */
export function SettingsSection({ title, children }: { title?: string; children: ReactNode }) {
  return <section className="lab-setting-section" aria-label={title}>
    {title ? <SettingsGroupTitle>{title}</SettingsGroupTitle> : null}
    <Card className="lab-setting-card">{children}</Card>
  </section>;
}

/**
 * One setting: its name and a line of help on the left, its control on the right. When the card is narrower than 520 px the control goes
 * under the name at full width. A row whose control is a switch (`SwitchRow`) never stacks: the switch stays beside the name.
 */
export function SettingsRow({ label, hint, children, id, switchRow = false }: { label: string; hint?: string; children?: ReactNode; id?: string; switchRow?: boolean }) {
  return <div className="lab-setting-row" data-inset="card" data-switch={switchRow ? '' : undefined} {...(id ? { id } : {})}>
    <div className="lab-setting-text"><strong>{label}</strong>{hint ? <small>{hint}</small> : null}</div>
    {children ? <div className="lab-setting-control">{children}</div> : null}
  </div>;
}

/** A setting that is on or off: its name and help wrap on the left, the switch stays whole beside them at every width. */
export function SwitchRow({ label, hint, checked, onChange, disabled, id }: {
  label: string; hint?: string; checked: boolean; onChange(next: boolean): void; disabled?: boolean; id?: string;
}) {
  return <SettingsRow label={label} switchRow {...(hint ? { hint } : {})} {...(id ? { id } : {})}>
    <Toggle checked={checked} label={label} onChange={onChange} {...(disabled === undefined ? {} : { disabled })} />
  </SettingsRow>;
}
