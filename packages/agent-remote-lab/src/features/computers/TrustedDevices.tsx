import { useEffect, useRef, useState } from 'react';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { Button } from '../../ui/Button.js';
import { enrollDevice, inventory, revokeDevice, type TrustInventory, type TrustTarget } from '../../kernel/trusted-device.js';

export function TrustedDevices({ recent }: { recent: boolean }) {
  const t = useTranslate();
  const [data, setData] = useState<TrustInventory>();
  const [pending, setPending] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const code = useRef<HTMLDivElement>(null);
  useEffect(() => { if (pending) code.current?.scrollIntoView({ block: 'center' }); }, [pending]);
  const controller = useRef<AbortController>();
  async function run(action?: TrustTarget | string, scope: 'controller-update' | 'provider-executable' = 'provider-executable') {
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setFailed(false); setBusy(true); setPending(undefined);
    try {
      if (typeof action === 'string') await revokeDevice(action, abort.signal);
      else if (action && data) await enrollDevice(data, action, scope, abort.signal, code => { if (!abort.signal.aborted) setPending(code); });
      const result = await inventory(abort.signal);
      if (!abort.signal.aborted) setData(result);
    } catch {
      if (!abort.signal.aborted) { setFailed(true); setData(undefined); }
    } finally {
      if (!abort.signal.aborted) { setBusy(false); setPending(undefined); }
    }
  }
  useEffect(() => { void run(); return () => controller.current?.abort(); }, []);
  return <section aria-labelledby="trusted-devices-title">
    <div className="gateway-security-heading"><h2 id="trusted-devices-title">{t('settings.security.devices')}</h2>
      <Button size="small" disabled={busy} onClick={() => void run()}>{t('common.refresh')}</Button></div>
    <p>{t('settings.security.devicesDescription')}</p>
    {failed ? <p role="alert">{t('settings.security.devicesFailed')}</p> : null}
    {pending ? <div ref={code} role="status" className="gateway-security-confirmation"><p><strong>{t('settings.security.deviceCode', { code: pending })}</strong></p>
      <Button variant="plain" onClick={() => void run()}>{t('common.cancel')}</Button></div> : null}
    {data ? <>
      <p style={{ overflowWrap: 'anywhere' }}>{data.label === data.subject ? null : data.label + ' · '}<code>{data.subject}</code></p>
      {!data.targets.length ? <p>{t('settings.security.devicesEmpty')}</p> : null}
      <ul className="gateway-security-list">{data.targets.map(target => <li key={target.hostId}>
        <div><strong>{target.name}</strong><p>{t('settings.security.deviceHost')} <code>{target.hostId}</code></p><p>{t('settings.security.deviceInstallation')} <code>{target.installationId}</code></p>
          {!target.persistent ? <p>{t('settings.security.deviceUpgrade')}</p> : null}</div>
        <div style={{ display: 'grid', gap: 8, justifyItems: 'start' }}>{target.connectionId && target.updates && !data.grants.some(item => item.current && item.hostId === target.hostId && item.scope === 'controller-update')
          ? <Button size="small" disabled={busy || !recent} onClick={() => void run(target, 'controller-update')}>{t('settings.security.trustUpdates')}</Button> : null}
        {target.connectionId && !data.grants.some(item => item.current && item.hostId === target.hostId && item.scope === 'provider-executable')
          ? <Button size="small" disabled={busy || !recent} onClick={() => void run(target)}>{t('settings.security.deviceTrust')}</Button> : null}</div>
      </li>)}</ul>
      {!recent ? <p>{t('settings.security.deviceSignIn')}</p> : null}
      <ul className="gateway-security-list">{data.grants.map(item => <li key={item.id}>
        <div><strong>{item.current ? t('settings.security.thisBrowser') : item.label}</strong>
          <p>{data.targets.find(target => target.hostId === item.hostId)?.name} · <code>{item.id.slice(0, 8)}</code></p>
          <p>{t('settings.security.deviceHost')} <code>{item.hostId}</code></p><p>{t('settings.security.deviceInstallation')} <code>{item.installationId}</code></p>
          <p>{item.scope === 'controller-update' ? t('settings.security.trustUpdates') : t('settings.security.deviceTrust')}</p>
          <p>{item.expiresAt ? t('settings.security.deviceExpires', { time: new Date(item.expiresAt).toLocaleString() }) : t('settings.security.trustDuration')}</p></div>
        <Button size="small" variant="destructive" disabled={busy} onClick={() => void run(item.id)}>{t('settings.security.deviceRevoke')}</Button>
      </li>)}</ul>
    </> : null}
  </section>;
}
