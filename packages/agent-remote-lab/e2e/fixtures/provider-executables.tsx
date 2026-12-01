import { createRoot } from 'react-dom/client';
import { LocaleContext } from '@orchardworks/agent-client-web/react';
import { HostProviders } from '../../src/features/computers/HostProviders';
import { RemoteHostClient } from '../../src/kernel/directory-client';
import type { RemoteHost } from '../../src/kernel/remote-host.js';
import '../../src/ui/tokens.css';
import '../../src/app.css';
import '../../src/features/settings/host-page.css';

// The providers section of a Windows computer's Coding agents tab, read through the real Host client; the spec answers the Relay routes.
const params = new URLSearchParams(location.search);
const host: RemoteHost = { id: 'win', name: 'office-windows', online: true, managed: true, access: 'owner', providerManagement: true, ...(params.get('capable') !== '0' ? { providerExecutables: true as const } : {}) };
createRoot(document.getElementById('root')!).render(
  <LocaleContext.Provider value={params.get('locale') === 'zh' ? 'zh' : 'en'}>
    <main style={{ maxWidth: 520, padding: 12, boxSizing: 'border-box' }}><HostProviders host={host} service={new RemoteHostClient(location.origin)} visible /></main>
  </LocaleContext.Provider>);
