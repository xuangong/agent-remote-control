import { useEffect, useState } from 'react';
import { BOT_MISSION_LIMIT } from '@orchardworks/agent-remote-protocol';
import { Field, SaveBar, TextArea } from '@orchardworks/agent-client-web/primitives';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { DetailsBody } from './details-kit.js';

/** A bot's mission as the person writes it; saving an empty text clears it. */
export interface MissionChoice { readonly text: string; save(text: string): void }

export function MissionEditor({ mission }: { mission: MissionChoice }) {
  const t = useTranslate();
  const [draft, setDraft] = useState(mission.text);
  const [saved, setSaved] = useState(false);
  useEffect(() => { setDraft(mission.text); }, [mission.text]);
  const dirty = draft.trim() !== mission.text;
  return <DetailsBody>
    <Field className="lab-details-field-bare" label={t('details.mission')} hint={<>{t('details.missionHint')} <span className="lab-details-count">{t('details.charCount', { count: draft.length, max: BOT_MISSION_LIMIT })}</span></>}>
      <TextArea value={draft} maxLength={BOT_MISSION_LIMIT} rows={3} maxRows={8} onChange={event => { setDraft(event.target.value); setSaved(false); }} />
    </Field>
    <SaveBar dirty={dirty} saved={saved} saveLabel={t('common.save')} savedLabel={t('common.saved')} discardLabel={t('common.discard')}
      onSave={() => { mission.save(draft.trim()); setSaved(true); }} onDiscard={() => setDraft(mission.text)} />
  </DetailsBody>;
}
