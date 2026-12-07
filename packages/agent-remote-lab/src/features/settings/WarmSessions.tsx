import { useEffect, useRef, useState } from 'react';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import type { MessageKey } from '@orchardworks/agent-client';
import { DirectoryError } from '../../kernel/directory-client.js';
import type { RemoteHost } from '../../kernel/remote-host.js';
import { Button } from '../../ui/Button.js';
import { SettingsLoading, SettingsNote, SettingsRow, SettingsSection, SwitchRow } from '../../ui/SettingsRow.js';

/** What the Relay keeps about keeping sessions ready on a Host: the owner's limit (0 is off), the default and the most. */
export interface WarmSessionsService {
  /** `residentCap`: the owner's cap of resident runtimes, null for the Host's own figure; absent from a Relay that does not keep one. */
  warmLimit(hostId: string): Promise<{ limit: number; default: number; max: number; residentCap?: number | null }>;
  setWarmLimit(hostId: string, limit: number): Promise<{ limit: number }>;
  setResidentCap?(hostId: string, residentCap: number | null): Promise<{ residentCap: number | null }>;
}
/** Where a cap the owner sets starts: the figure of a 16 GB computer. */
export const RESIDENT_CAP_START = 5;

export function warmSessionsRefusal(error: unknown): MessageKey {
  return error instanceof DirectoryError && error.status === 403 ? 'settings.warmSessions.forbidden' : 'settings.warmSessions.failed';
}

/**
 * "Keep sessions ready" of a Host the reader owns: a switch, and how many sessions its Controller keeps resident ahead of the person (the budget K); then how many runtimes the Host
 * keeps resident at most: automatic (from its memory) or the owner's figure. A refusal says why and puts the figure back where the Relay has it.
 */
export function WarmSessions({ host, service }: { host: RemoteHost; service: WarmSessionsService }) {
  const t = useTranslate();
  const [state, setState] = useState<{ limit: number; remembered: number; max: number; residentCap?: number | null; rememberedCap: number }>();
  const [refusal, setRefusal] = useState<MessageKey>();
  const [busy, setBusy] = useState(false);
  const current = useRef(host.id); current.current = host.id;
  useEffect(() => {
    let live = true;
    setState(undefined); setRefusal(undefined);
    service.warmLimit(host.id).then(value => { if (live) setState({ limit: value.limit, remembered: value.limit || value.default, max: value.max,
      ...(value.residentCap === undefined ? {} : { residentCap: value.residentCap }), rememberedCap: value.residentCap ?? RESIDENT_CAP_START }); },
      () => { if (live) setRefusal('settings.warmSessions.failed'); });
    return () => { live = false; };
  }, [host.id, service]);
  async function change(limit: number) {
    const before = state;
    if (!before) return;
    setBusy(true); setRefusal(undefined);
    setState({ ...before, limit, remembered: limit || before.remembered });
    try { const saved = await service.setWarmLimit(host.id, limit); if (current.current === host.id) setState({ ...before, limit: saved.limit, remembered: saved.limit || before.remembered }); }
    catch (error) { if (current.current === host.id) { setState(before); setRefusal(warmSessionsRefusal(error)); } }
    finally { setBusy(false); }
  }
  async function changeCap(residentCap: number | null) {
    const before = state;
    if (!before || !service.setResidentCap) return;
    setBusy(true); setRefusal(undefined);
    setState({ ...before, residentCap, rememberedCap: residentCap ?? before.rememberedCap });
    try { const saved = await service.setResidentCap(host.id, residentCap); if (current.current === host.id) setState({ ...before, residentCap: saved.residentCap, rememberedCap: saved.residentCap ?? before.rememberedCap }); }
    catch (error) { if (current.current === host.id) { setState(before); setRefusal(warmSessionsRefusal(error)); } }
    finally { setBusy(false); }
  }
  if (!state) return refusal ? <SettingsSection title={t('settings.warmSessions')}><SettingsNote tone="danger">{t(refusal)}</SettingsNote></SettingsSection> : <SettingsLoading title={t('settings.warmSessions')} />;
  const on = state.limit > 0;
  return <SettingsSection title={t('settings.warmSessions')}>
    <SwitchRow label={t('settings.warmSessions.label')} hint={t('settings.warmSessions.hint')} checked={on} disabled={busy} onChange={next => void change(next ? state.remembered : 0)} />
    {on ? <SettingsRow label={t('settings.warmSessions.count')} hint={t('settings.warmSessions.countHint')}>
      <Button size="small" aria-label={t('settings.warmSessions.fewer')} disabled={busy || state.limit <= 1} onClick={() => void change(state.limit - 1)}>−</Button>
      <strong data-warm-limit aria-live="polite">{state.limit}</strong>
      <Button size="small" aria-label={t('settings.warmSessions.more')} disabled={busy || state.limit >= state.max} onClick={() => void change(state.limit + 1)}>+</Button>
    </SettingsRow> : null}
    {state.residentCap !== undefined && service.setResidentCap ? <>
      <SwitchRow label={t('settings.warmSessions.residentAuto')} hint={t('settings.warmSessions.residentAutoHint')} checked={state.residentCap === null} disabled={busy}
        onChange={next => void changeCap(next ? null : state.rememberedCap)} />
      {state.residentCap !== null ? <SettingsRow label={t('settings.warmSessions.residentCap')} hint={t('settings.warmSessions.residentCapHint')}>
        <Button size="small" aria-label={t('settings.warmSessions.residentFewer')} disabled={busy || state.residentCap <= 1} onClick={() => void changeCap(state.residentCap! - 1)}>−</Button>
        <strong data-resident-cap aria-live="polite">{state.residentCap}</strong>
        <Button size="small" aria-label={t('settings.warmSessions.residentMore')} disabled={busy || state.residentCap >= state.max} onClick={() => void changeCap(state.residentCap! + 1)}>+</Button>
      </SettingsRow> : null}
    </> : null}
    {refusal ? <SettingsNote tone="danger">{t(refusal)}</SettingsNote> : null}
  </SettingsSection>;
}
