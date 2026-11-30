import { useState } from 'react';
import { Notice } from '@orchardworks/agent-client-web/primitives';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { SwitchRow } from '../../ui/SettingsRow.js';
import { DetailsBody } from './details-kit.js';
import type { RoutinesChoice } from './RoutinesList.js';

/**
 * The person's switch for this bot's unattended work, as a settings row: the name and its line of help wrap beside one switch that is
 * never clipped or stacked, at any width. The switch waits while the change is sent; a refusal says so under the row.
 */
export function BotPauseRow({ routines }: { routines: Pick<RoutinesChoice, 'botPaused' | 'pauseBot'> }) {
  const t = useTranslate();
  const [pending, setPending] = useState(false), [failed, setFailed] = useState(false);
  if (!routines.pauseBot) return null;
  const change = async (paused: boolean) => {
    if (pending) return;
    setPending(true); setFailed(false);
    try { await routines.pauseBot!(paused); } catch { setFailed(true); } finally { setPending(false); }
  };
  return <>
    <SwitchRow label={t('routines.botPause')} hint={t('routines.botPause.hint')} checked={!!routines.botPaused} disabled={pending} onChange={paused => void change(paused)} />
    {failed ? <DetailsBody><Notice tone="danger">{t('routines.failed')}</Notice></DetailsBody> : null}
  </>;
}
