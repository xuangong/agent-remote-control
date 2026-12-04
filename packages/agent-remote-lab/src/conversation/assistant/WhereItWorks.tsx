import { useTranslate } from '@orchardworks/agent-client-web/react';
import { RunsOnValue } from '../RunsOn.js';
import { SettingsRow } from '../../ui/SettingsRow.js';
import type { AssistantWhere } from './details-host.js';

/** Where the assistant works: its agent (with the agents before a handoff) and its machine, with whether it is online. */
export function WhereItWorks({ where }: { where: AssistantWhere }) {
  const t = useTranslate();
  return <>
    <SettingsRow label={t('details.agent')} switchRow {...(where.earlier.length ? { hint: t('details.earlier', { agents: where.earlier.join(' → ') }) } : {})}>
      <span className="lab-assistant-value">{where.provider}</span></SettingsRow>
    <SettingsRow label={t('hosts.runsOn')} switchRow {...(where.uninstalledAt !== undefined ? { hint: t('details.uninstalledShort') } : where.online === false ? { hint: t('details.offline') } : {})}>
      <span className="lab-assistant-value" data-online={where.online}>{where.online !== undefined ? <i className="lab-assistant-online" aria-hidden="true" /> : null}{where.hostId ? <RunsOnValue hostId={where.hostId} fallback={where.host} /> : where.host}</span></SettingsRow>
  </>;
}
