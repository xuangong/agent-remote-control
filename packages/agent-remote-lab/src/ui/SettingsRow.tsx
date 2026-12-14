import type { ReactNode } from 'react';
import { Card, Notice, Skeleton, Toggle, type NoticeTone } from '@orchardworks/agent-client-web/primitives';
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
export function SwitchRow({ label, hint, checked, onChange, disabled, id, toggleLabel }: {
  label: string; hint?: string; /** The switch's own name when it says more than the row's. */ toggleLabel?: string; checked: boolean; onChange(next: boolean): void; disabled?: boolean; id?: string;
}) {
  return <SettingsRow label={label} switchRow {...(hint ? { hint } : {})} {...(id ? { id } : {})}>
    <Toggle checked={checked} label={toggleLabel ?? label} onChange={onChange} {...(disabled === undefined ? {} : { disabled })} />
  </SettingsRow>;
}

/** A line of help or status inside a card, on the card inset. With a `tone` it is a Notice (warning or danger) and may carry one action. */
export function SettingsNote({ tone, action, children, ...rest }: { tone?: NoticeTone; action?: ReactNode; children: ReactNode; role?: 'status' | 'alert'; 'data-push-note'?: string }) {
  if (tone) return <div className="lab-setting-notice" data-inset="card" {...(rest['data-push-note'] ? { 'data-push-note': rest['data-push-note'] } : {})}><Notice tone={tone} {...(action ? { action } : {})}>{children}</Notice></div>;
  return <p className="lab-setting-note" data-inset="card" {...rest}>{children}</p>;
}

/** Fields, a table or a list on one card: the card inset around them, the field gap between them. */
export function SettingsBody({ label, children }: { label?: string; children: ReactNode }) {
  return <div className="lab-setting-body" data-inset="card" {...(label ? { role: 'group', 'aria-label': label } : {})}>{children}</div>;
}

/** A form on one card: the same body, submitted as a form. Enter in a single-line field submits it even when its Save is a plain button. */
export function SettingsForm({ label, onSubmit, children }: { label?: string; onSubmit(): void; children: ReactNode }) {
  return <form className="lab-setting-body" data-inset="card" {...(label ? { 'aria-label': label } : {})} onSubmit={event => { event.preventDefault(); onSubmit(); }}
    onKeyDown={event => { if (event.key === 'Enter' && event.target instanceof HTMLInputElement && event.target.type !== 'submit' && !event.nativeEvent.isComposing) { event.preventDefault(); onSubmit(); } }}>{children}</form>;
}

/** Fields side by side that wrap as the card narrows: each keeps at least 140 px. */
export function SettingsFields({ children }: { children: ReactNode }) {
  return <div className="lab-setting-fields">{children}</div>;
}

/** The buttons of a block, on the card inset; they wrap and never break a label. */
export function SettingsActions({ children }: { children: ReactNode }) {
  return <div className="lab-setting-actions" data-inset="card">{children}</div>;
}

/** A name with its secondary line and trailing control as one list item of a card (a skill, a computer, a person's fact). */
export function SettingsItem({ title, meta, children, actions, 'data-skill': skill }: { title: ReactNode; meta?: ReactNode; children?: ReactNode; actions?: ReactNode; 'data-skill'?: string }) {
  return <li className="lab-setting-item" {...(skill ? { 'data-skill': skill } : {})}>
    <div className="lab-setting-item-head"><div className="lab-setting-item-text"><strong>{title}</strong>{meta ? <small>{meta}</small> : null}</div>{actions ? <div className="lab-setting-item-actions">{actions}</div> : null}</div>
    {children}
  </li>;
}

/** A list of `SettingsItem`s on one card, its items on the card inset and divided by hairlines. */
export function SettingsList({ label, children }: { label: string; children: ReactNode }) {
  return <ul className="lab-setting-list" data-inset="card" aria-label={label}>{children}</ul>;
}

/** What a section shows while its data is on the way: its title and the shape of its content, announced as busy. */
export function SettingsLoading({ title }: { title: string }) {
  return <section className="lab-setting-section" aria-label={title} aria-busy="true">
    <SettingsGroupTitle>{title}</SettingsGroupTitle>
    <Card className="lab-setting-card"><div className="lab-setting-body" data-inset="card"><Skeleton lines={3} /></div></Card>
  </section>;
}
