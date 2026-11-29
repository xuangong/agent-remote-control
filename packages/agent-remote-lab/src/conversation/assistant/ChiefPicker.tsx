import { useEffect, useState } from 'react';
import { Field, SaveBar, Select } from '@orchardworks/agent-client-web/primitives';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { DetailsBody } from './details-kit.js';

/** Who manages a standing bot, and the chiefs the person may move it to: themselves, or another standing bot. */
export interface ChiefChoice {
  readonly current?: { readonly botId: string; readonly name: string };
  readonly choices: readonly { readonly botId: string; readonly name: string }[];
  move(chief: string | null): Promise<void> | void;
}
const PERSON = '';

export function ChiefPicker({ chief }: { chief: ChiefChoice }) {
  const t = useTranslate();
  const stored = chief.current?.botId ?? PERSON;
  const [value, setValue] = useState(stored);
  const [saving, setSaving] = useState(false), [saved, setSaved] = useState(false);
  useEffect(() => { setValue(stored); }, [stored]);
  const save = async () => {
    setSaving(true);
    try { await chief.move(value === PERSON ? null : value); setSaved(true); } finally { setSaving(false); }
  };
  return <DetailsBody>
    <Field className="lab-details-field-bare" label={t('details.chief')} hint={t('details.chiefHint')}>
      <Select value={value} onChange={event => { setValue(event.target.value); setSaved(false); }}>
        <option value={PERSON}>{t('details.chiefPerson')}</option>
        {chief.choices.map(choice => <option key={choice.botId} value={choice.botId}>{choice.name}</option>)}
      </Select>
    </Field>
    <SaveBar dirty={value !== stored} saving={saving} saved={saved} saveLabel={t('common.save')} savedLabel={t('common.saved')} discardLabel={t('common.discard')}
      onSave={() => void save()} onDiscard={() => setValue(stored)} />
  </DetailsBody>;
}
