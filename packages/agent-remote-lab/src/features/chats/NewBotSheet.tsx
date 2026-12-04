import { useId } from 'react';
import type { CreateSessionOptions, SessionDirectoryClient } from '../../kernel/directory-client.js';
import { Button, Dialog, Field, Notice, Select, TextInput } from '@orchardworks/agent-client-web/primitives';
import { WorkspaceSelect } from '../../kernel/WorkspaceSelect.js';
import { useTranslate } from '@orchardworks/agent-client-web/react';

export interface NewBotChoice { id: string; name: string; disabled?: boolean; /** How much room the computer has, when its figures are known. */ load?: 'idle' | 'busy' | 'overloaded' }

/**
 * Bot mode's New assistant: where the session runs (Host, provider, workspace) and the group it goes into, nothing more; model and permissions are set in
 * its composer like any conversation's. Starting it creates the session and puts it in the chosen group; in the default group (Ungrouped) it gets a group of its own named after it, which then follows
 * the session's title until renamed. A dialog: centred on a desktop, a sheet on a phone.
 */
export function NewBotSheet({ open, onClose, groups, groupId, onGroupChange, hosts, hostId, onHostChange, providers, providerId, nativeProviderId, onProviderChange, directory, options, onOptionsChange,
  canBrowse, unavailableReason, starting, failure, onStart }: {
  open: boolean; onClose(): void;
  /** The groups people made, in their order, and the one the assistant goes into (absent: the default group, Ungrouped). */
  groups: readonly NewBotChoice[]; groupId?: string; onGroupChange(groupId: string | undefined): void;
  hosts: readonly NewBotChoice[]; hostId: string; onHostChange(hostId: string): void;
  /** `providerId` is the chosen entry of `providers`; `nativeProviderId` the Host's provider ID behind it, for its workspaces. */
  providers: readonly NewBotChoice[]; providerId: string; nativeProviderId: string; onProviderChange(id: string): void;
  directory?: SessionDirectoryClient; options: CreateSessionOptions; onOptionsChange(options: CreateSessionOptions): void; canBrowse: boolean;
  unavailableReason?: string; starting: boolean; failure?: string; onStart(): void;
}) {
  const t = useTranslate();
  const form = useId();
  const ready = !!providerId && providers.some(provider => provider.id === providerId) && !unavailableReason;
  return <Dialog open={open} title={t('assistants.new')} onClose={() => { if (!starting) onClose(); }} footer={<>
      <Button variant="plain" disabled={starting} onClick={onClose}>{t('common.cancel')}</Button>
      <Button type="submit" form={form} variant="primary" disabled={!ready || starting} aria-busy={starting || undefined}>{starting ? t('navigation.newBot.starting') : t('navigation.newBot.start')}</Button>
    </>}>
    <form id={form} className="lab-new-bot" aria-label={t('assistants.new')} onSubmit={event => { event.preventDefault(); if (ready && !starting) onStart(); }}>
      {hosts.length > 1
        ? <Field label={t('navigation.host')}><Select value={hostId} disabled={starting} onChange={event => onHostChange(event.target.value)}>
          {hosts.map(host => <option key={host.id} value={host.id} disabled={host.disabled} {...(host.load ? { 'data-load': host.load } : {})}>{host.load ? `${host.name} · ${t(`hosts.load.${host.load}`)}` : host.name}</option>)}</Select></Field>
        // One Host is still named: the bot runs there.
        : hosts.length === 1 ? <Field label={t('navigation.host')}><TextInput readOnly value={hosts[0]!.name} /></Field> : null}
      <Field label={t('navigation.provider')}><Select value={providerId} disabled={starting || !providers.length} onChange={event => onProviderChange(event.target.value)}>
        {!providers.length ? <option value="">{t('navigation.newBot.noProvider')}</option> : null}
        {providers.map(provider => <option key={provider.id} value={provider.id} disabled={provider.disabled}>{provider.name}</option>)}</Select></Field>
      {directory && nativeProviderId ? <WorkspaceSelect directory={directory} providerId={nativeProviderId} disabled={starting} canBrowse={canBrowse}
        value={{ workspaceId: options.cwd ? undefined : options.workspaceId, path: options.cwd }}
        onChange={selection => onOptionsChange({ ...options, workspaceId: selection.workspaceId, cwd: selection.workspaceId ? undefined : selection.path })} /> : null}
      <Field label={t('navigation.newBot.group')}><Select value={groupId ?? ''} disabled={starting} onChange={event => onGroupChange(event.target.value || undefined)}>
        {groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
        <option value="">{t('navigation.groups.default')}</option></Select></Field>
      <p className="lab-sheet-note">{unavailableReason ?? t('navigation.newBot.note')}</p>
      {failure ? <Notice tone="danger">{failure}</Notice> : null}
    </form>
  </Dialog>;
}
