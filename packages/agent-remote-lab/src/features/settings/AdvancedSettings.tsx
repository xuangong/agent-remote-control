import type { ReactNode } from 'react';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { Button } from '@orchardworks/agent-client-web/primitives';
import { LayoutDiagnosticsSettings } from './LayoutDiagnosticsSettings.js';
import { SettingsBody, SettingsRow, SettingsSection } from './SettingsRow.js';

/** Settings > Advanced: layout diagnostics, Trace and the Replica Inspector; `playback` carries a recorded fixture's controls. */
export function AdvancedSettings({ openTrace, openInspector, playback }: { openTrace(): void; openInspector(): void; playback?: ReactNode }) {
  const t = useTranslate();
  return <>
    <LayoutDiagnosticsSettings />
    <SettingsSection title={t('settings.advanced.diagnosis')}>
      <SettingsRow label={t('settings.advanced.trace')}><Button size="small" onClick={openTrace}>{t('common.open')}</Button></SettingsRow>
      <SettingsRow label={t('settings.advanced.inspector')}><Button size="small" onClick={openInspector}>{t('common.show')}</Button></SettingsRow>
    </SettingsSection>
    {playback ? <SettingsSection><SettingsBody>{playback}</SettingsBody></SettingsSection> : null}
  </>;
}
