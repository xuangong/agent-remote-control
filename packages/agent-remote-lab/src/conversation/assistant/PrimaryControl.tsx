import { useState } from 'react';
import { errorWords } from '@orchardworks/agent-client';
import { Notice } from '@orchardworks/agent-client-web/primitives';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { SwitchRow } from '../../ui/SettingsRow.js';
import { DetailsBody } from './details-kit.js';

/** Whether a standing bot is the person's primary bot, whether it can be (it reports to the person), and the change. */
export interface PrimaryChoice {
  readonly current: boolean;
  readonly eligible: boolean;
  set(primary: boolean): Promise<void>;
}

/** The primary mark as one switch row: its name, a line of what the mark means or why this bot cannot have it, and the switch. */
export function PrimaryControl({ primary }: { primary: PrimaryChoice }) {
  const t = useTranslate();
  const [pending, setPending] = useState(false), [error, setError] = useState<string>();
  const change = async (value: boolean) => {
    if (pending) return;
    setPending(true); setError(undefined);
    try { await primary.set(value); } catch (reason) { setError(errorWords(reason, t, 'details.primaryRefused')); } finally { setPending(false); }
  };
  return <>
    <SwitchRow label={t('details.primaryLabel')} hint={primary.current ? t('details.primaryIs') : primary.eligible ? t('details.primaryHint') : t('details.primaryRefused')}
      checked={primary.current} disabled={pending || (!primary.current && !primary.eligible)} onChange={value => void change(value)} />
    {error ? <DetailsBody><Notice tone="danger">{error}</Notice></DetailsBody> : null}
  </>;
}
