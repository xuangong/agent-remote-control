import { useContext } from 'react';
import type { BackgroundModelChoices, UnattendedSettings } from '@orchardworks/agent-remote-protocol';
import { backgroundOptionLabel, noPricedWords } from '@orchardworks/agent-client';
import { Select } from '@orchardworks/agent-client-web/primitives';
import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import { SettingsNote, SettingsRow, SettingsSection } from '../../ui/SettingsRow.js';

/**
 * The account's model for background work (component `background-model`): one row per provider of the account's bots, a choice among the models the Host
 * lists for it with the cost of a reference run, and "Automatic (cheapest priced)" by default. Warns where nothing priced can be chosen, and where a
 * saved choice is no longer listed.
 */
export function BackgroundModelSettings({ choices, settings, busy, choose }: {
  choices: Readonly<Record<string, BackgroundModelChoices>>; settings: UnattendedSettings; busy: boolean; choose(provider: string, model: string | null): void;
}) {
  const t = useTranslate(), locale = useContext(LocaleContext);
  const providers = Object.entries(choices).map(([id, entry]) => ({ id, entry, name: entry.label ?? id })).sort((a, b) => a.name.localeCompare(b.name));
  return <SettingsSection title={t('routines.background.title')}>
    <SettingsNote>{t('routines.background.hint')}</SettingsNote>
    {providers.length ? providers.map(({ id, entry, name }) => {
      const saved = settings.backgroundModels?.[id], gone = saved !== undefined && entry.resolved.flags?.includes('account model not listed') === true;
      return <div key={id} data-provider={id}>
        <SettingsRow label={name} {...(!saved && entry.automatic ? { hint: t('routines.background.automaticNow', { model: entry.automatic }) } : !entry.listed && !saved ? { hint: t('routines.background.noList', { provider: name }) } : {})}>
          <Select aria-label={t('routines.background.provider', { provider: name })} value={saved ?? ''} disabled={busy} onChange={event => choose(id, event.target.value || null)}>
            <option value="">{t('routines.background.automatic')}</option>
            {saved && !entry.models.some(option => option.value === saved) ? <option value={saved}>{saved}</option> : null}
            {entry.models.map(option => <option key={option.value} value={option.value}>{backgroundOptionLabel(option, locale, t)}</option>)}
          </Select>
        </SettingsRow>
        {gone ? <SettingsNote tone="warning">{t('routines.background.gone', { model: saved!, provider: name })}</SettingsNote> : null}
        {entry.resolved.source === 'fallback' && entry.flag === 'no priced model' ? <SettingsNote tone="warning">{noPricedWords(name, undefined, t)}</SettingsNote> : null}
      </div>;
    }) : <SettingsNote>{t('routines.background.empty')}</SettingsNote>}
  </SettingsSection>;
}
