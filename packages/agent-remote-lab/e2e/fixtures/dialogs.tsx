// The dialogs of the Workbench on one page: `?dialog=new|make-bot|held|unbind|bind|workbench|remove` opens one over a plain page, so desktop shows it
// centred and the phone as a sheet. `window.dialogEvents` records what the person chose.
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { LocaleProvider } from '@orchardworks/agent-client-web/react';
import { bindLanguage } from '@orchardworks/agent-client-web/browser';
import { NewBotSheet } from '../../src/features/chats/NewBotSheet.js';
import { RemoveBotSheet } from '../../src/features/chats/RemoveBotSheet.js';
import { BotWorkbenchSheets } from '../../src/features/windows/BotWorkbenchSheets.js';
import { SessionUseDialog } from '../../src/features/sessions/SessionUseDialog.js';
import type { CreateSessionOptions, SessionDirectoryClient } from '../../src/kernel/directory-client.js';
import '../../src/session-view-styles';
import './orchard-primitives.css';

const events: string[] = (window as unknown as { dialogEvents: string[] }).dialogEvents = [];
const which = new URLSearchParams(location.search).get('dialog') ?? 'new';
const directory = { workspaces: async () => ({ workspaces: [{ id: 'w1', name: 'shop-web', path: '/Users/studio/projects/shop-web' }, { id: 'w2', name: 'infra', path: '/Users/studio/projects/infra' }] }) } as unknown as SessionDirectoryClient;
const bots = [{ botId: 'b1', name: 'Chief of staff' }, { botId: 'b2', name: 'Release tracker' }];

function Page() {
  const [open, setOpen] = useState(true);
  const [options, setOptions] = useState<CreateSessionOptions>({});
  // ?group=research opens New assistant from that group's context; without it the field starts on Ungrouped.
  const [groupId, setGroupId] = useState<string | undefined>(new URLSearchParams(location.search).get('group') ?? undefined);
  const [name, setName] = useState('Fix the failing build on the shop-web checkout');
  const close = () => { events.push('close'); setOpen(false); };
  if (!open) return <p>Closed</p>;
  // ?cast=guide leaves the page behind the dialog empty, as the user guide's screenshots show it.
  const page = new URLSearchParams(location.search).get('cast') === 'guide' ? <main /> : <main style={{ padding: 16 }}><h1>Chats</h1><p>The page behind the dialog.</p></main>;
  const dialog = which === 'new' ? <NewBotSheet open onClose={close} groups={[{ id: 'research', name: 'Research' }, { id: 'notes', name: 'Notes' }]} {...(groupId ? { groupId } : {})} onGroupChange={id => { events.push(`group:${id ?? 'default'}`); setGroupId(id); }} hosts={[{ id: 'h1', name: 'Studio Mac' }, { id: 'h2', name: 'Build box' }]} hostId="h1" onHostChange={id => events.push(`host:${id}`)}
      providers={[{ id: 'p1', name: 'Claude' }, { id: 'p2', name: 'Codex' }]} providerId="p1" nativeProviderId="claude" onProviderChange={id => events.push(`provider:${id}`)} directory={directory} options={options} onOptionsChange={setOptions}
      canBrowse starting={false} onStart={() => events.push('start')} />
    : which === 'make-bot' || which === 'held' ? <SessionUseDialog title="Fix the failing build" providerId="claude" name={name} phase={which === 'held' ? 'held' : 'confirm'} onName={setName} onConfirm={() => events.push('make-bot')} onTakeOver={() => events.push('take-over')} onCancel={close} />
    : which === 'remove' ? <RemoveBotSheet name="Helper" groupTitle="Research" window={undefined} viewId="v1" onCancel={close} onRemove={() => events.push('remove')} />
    : <BotWorkbenchSheets sheet={which === 'bind' ? 'bind' : which === 'unbind' ? 'unbind' : 'new'} bots={bots} boundName="Chief of staff" busy={false} onClose={close} onFree={() => events.push('free')} onOpenBot={id => events.push(`open:${id}`)} onBind={id => events.push(`bind:${id}`)} onUnbind={() => events.push('unbind')} />;
  return <>{page}{dialog}</>;
}
createRoot(document.getElementById('root')!).render(<LocaleProvider language={bindLanguage(document, localStorage, window)}><Page /></LocaleProvider>);
