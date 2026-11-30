import { useTranslate } from '@orchardworks/agent-client-web/react';
import { useState, useSyncExternalStore } from 'react';
import { Button, Field, TextArea } from '@orchardworks/agent-client-web/primitives';
import { SettingsActions, SettingsBody, SettingsNote, SwitchRow, SettingsSection } from './SettingsRow.js';
import { clearLayoutDiagnostics, exportLayoutDiagnostics, getLayoutDiagnosticsStatus, startLayoutDiagnostics, stopLayoutDiagnostics, subscribeLayoutDiagnostics } from '../../kernel/layout-diagnostics.js';

export function LayoutDiagnosticsSettings() {
  const t = useTranslate();
  const state = useSyncExternalStore(subscribeLayoutDiagnostics, getLayoutDiagnosticsStatus, getLayoutDiagnosticsStatus);
  const [report, setReport] = useState<string>();
  const [message, setMessage] = useState('');
  const [copying, setCopying] = useState(false);
  function toggle() {
    setMessage(''); setReport(undefined);
    if (state.recording) stopLayoutDiagnostics();
    else startLayoutDiagnostics();
  }
  function snapshot() {
    stopLayoutDiagnostics();
    const text = exportLayoutDiagnostics();
    setReport(text);
    return text;
  }
  async function copy() {
    const text = snapshot();
    setCopying(true);
    try { await navigator.clipboard.writeText(text); setMessage(t('settings.diagnostics.copied')); }
    catch { setMessage(t('settings.diagnostics.copyManually')); }
    finally { setCopying(false); }
  }
  function download() {
    const text = snapshot();
    try {
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url; link.download = `arc-layout-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
      document.body.append(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      setMessage(t('settings.diagnostics.prepared'));
    } catch { setMessage(t('settings.diagnostics.downloadUnavailable')); }
  }
  return <SettingsSection title={t('settings.diagnostics.title')}>
    <SwitchRow label={t('settings.diagnostics.record')} hint={state.recording ? t('settings.diagnostics.recording') : t('settings.diagnostics.idle')} checked={state.recording} disabled={copying} onChange={toggle} />
    <SettingsNote>{t('settings.diagnostics.note')}</SettingsNote>
    {state.stopReason === 'timeout' ? <SettingsNote tone="warning">{t('settings.diagnostics.timeout')}</SettingsNote> : null}
    {state.hasRecording ? <SettingsActions>
      <Button size="small" disabled={copying} onClick={() => void copy()}>{copying ? t('settings.diagnostics.copying') : t('settings.diagnostics.copy')}</Button>
      <Button size="small" disabled={copying} onClick={download}>{t('settings.diagnostics.download')}</Button>
      <Button size="small" variant="destructive" disabled={copying} onClick={() => { clearLayoutDiagnostics(); setReport(undefined); setMessage(''); }}>{t('settings.diagnostics.clear')}</Button>
    </SettingsActions> : null}
    {message ? <SettingsNote role="status">{message}</SettingsNote> : null}
    {report ? <SettingsBody><Field label={t('settings.diagnostics.reportText')}>
      <TextArea readOnly value={report} rows={5} maxRows={10} spellCheck={false} onFocus={event => event.currentTarget.select()} />
    </Field></SettingsBody> : null}
  </SettingsSection>;
}
