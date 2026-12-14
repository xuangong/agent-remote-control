/**
 * The app's own word that push is off on a device that allows notifications (item 109): one card above the bottom edge says that
 * reminders come only while Orchard is open, with the tap that turns push on, and "Not now", which this device remembers. Settings >
 * Assistants says the same under "Notify me on this device".
 */
import { useState } from 'react';
import { Button, Notice } from '@orchardworks/agent-client-web/primitives';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { pushOffWhileAllowed, type PushDeviceControls } from '../kernel/usePushDevice.js';
import './push-off-notice.css';

const declinedKey = 'agent-remote:push-off-declined';
function declined(): boolean { try { return localStorage.getItem(declinedKey) === 'true'; } catch { return false; } }

export function PushOffNotice({ push, enabled, permission }: { push?: PushDeviceControls; enabled: boolean; permission: string }) {
  const t = useTranslate();
  const [hidden, setHidden] = useState(declined);
  if (!push || hidden || !enabled || !pushOffWhileAllowed(push, permission === 'granted')) return null;
  const decline = () => { try { localStorage.setItem(declinedKey, 'true'); } catch { /* Hidden for this page. */ } setHidden(true); };
  return <div className="lab-push-off-notice" data-push-note="off-allowed">
    <Notice action={<>
      <Button size="small" onClick={decline}>{t('approval.notNow')}</Button>
      <Button size="small" variant="primary" onClick={push.enable}>{t('common.enable')}</Button>
    </>}>{t('push.offNotice')}</Notice>
  </div>;
}
