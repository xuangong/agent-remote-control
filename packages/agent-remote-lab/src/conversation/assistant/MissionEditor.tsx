import { useContext, useEffect, useState } from 'react';
import { BOT_MISSION_LIMIT, PERSONALITY_LIMIT, type MissionVersion } from '@orchardworks/agent-remote-protocol';
import { Field, SaveBar, TextArea, TextInput } from '@orchardworks/agent-client-web/primitives';
import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import { DetailsBody } from './details-kit.js';

/**
 * A bot's mission as the person writes it; saving an empty text clears it. guidance: how it works, which its chief or the bot keeps beside the
 * mission; versions: who set the mission and guidance, when and why, oldest first (operating model 2.7).
 */
export interface MissionChoice { readonly text: string; readonly guidance?: string; readonly versions?: readonly MissionVersion[]; save(text: string): void }

/** The bot's personality as the person writes it: one line that refines the account's Style for this bot; an empty text clears it. */
export type PersonalityChoice = MissionChoice;

export function MissionEditor({ mission, personality }: { mission: MissionChoice; personality?: PersonalityChoice }) {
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
    {personality ? <PersonalityRow personality={personality} /> : null}
    {mission.guidance ? <Field label={t('details.guidance')} hint={t('details.guidanceHint')}>
      <p className="lab-details-guidance">{mission.guidance}</p>
    </Field> : null}
    {mission.versions?.length ? <MissionVersions versions={mission.versions} /> : null}
  </DetailsBody>;
}

/** The mission's versions, newest first: who set it, when and why, and the texts it set, folded. */
function MissionVersions({ versions }: { versions: readonly MissionVersion[] }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  return <Field label={t('details.missionVersions')} hint={t('details.missionVersionsHint')}>
    <ol className="lab-mission-versions">
      {[...versions].reverse().map(version => <li key={version.at} className="lab-mission-version">
        <span className="lab-mission-version-head">{t('details.missionVersionBy', { by: version.by, when: when.format(version.at) })}</span>
        {version.why ? <span className="lab-mission-version-why">{version.why}</span> : null}
        <details className="lab-mission-version-text">
          <summary>{t('details.missionVersionShow')}</summary>
          {version.mission ? <p>{version.mission}</p> : null}
          {version.guidance ? <p><strong>{t('details.guidance')}</strong>{'\n'}{version.guidance}</p> : null}
        </details>
      </li>)}
    </ol>
  </Field>;
}

function PersonalityRow({ personality }: { personality: PersonalityChoice }) {
  const t = useTranslate();
  const [draft, setDraft] = useState(personality.text);
  const [saved, setSaved] = useState(false);
  useEffect(() => { setDraft(personality.text); }, [personality.text]);
  const text = draft.replace(/\s+/g, ' ').trim(), dirty = text !== personality.text;
  return <>
    <Field className="lab-details-field-bare" label={t('details.personality')} hint={<>{t('details.personalityHint')} <span className="lab-details-count">{t('details.charCount', { count: draft.length, max: PERSONALITY_LIMIT })}</span></>}>
      <TextInput value={draft} maxLength={PERSONALITY_LIMIT} placeholder={t('details.personalityPlaceholder')} onChange={event => { setDraft(event.target.value); setSaved(false); }} />
    </Field>
    <SaveBar dirty={dirty} saved={saved} saveLabel={t('details.personalitySave')} savedLabel={t('common.saved')} discardLabel={t('common.discard')}
      onSave={() => { personality.save(text); setSaved(true); }} onDiscard={() => setDraft(personality.text)} />
  </>;
}
