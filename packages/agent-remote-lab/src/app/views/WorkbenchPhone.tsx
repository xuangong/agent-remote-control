// A bot workbench on a phone: its list of work, and the conversation a row pushes. The Window's tile stack is not used here.
import { useContext, useState } from 'react';
import { useTaskDirectory } from '@orchardworks/agent-client-web/react';
import { Button } from '../../ui/Button.js';
import { BotWorkbenchContext } from '../../features/windows/BotWorkbenchContext.js';
import { ownerTarget } from '../../features/windows/bot-workbench-teams.js';
import { SessionDockRail, type PrimarySessionGroupPane } from '../../kernel/SessionDock.js';
import type { useBotWorkbench } from '../useBotWorkbench.js';
import { WorkbenchLedger } from './WorkbenchLedger.js';
import { WorkbenchOverview, type WorkbenchSection } from './WorkbenchOverview.js';

export function WorkbenchPhone({ workbench, panes, openStored }: { workbench: ReturnType<typeof useBotWorkbench>; panes: readonly PrimarySessionGroupPane[]; openStored(id: string): void }) {
  const actions = useContext(BotWorkbenchContext);
  const [section, setSection] = useState<WorkbenchSection>('sessions');
  const directory = useTaskDirectory();
  const model = workbench.model;
  if (!model?.botId || !actions) return null;
  const botId = model.botId;
  const name = actions.bots.find(bot => bot.botId === botId)?.name ?? botId;
  const target = (ownerId: string) => ownerTarget(workbench.teams, model, ownerId);
  const openTile = (id: string) => {
    if (model.stored.some(tile => tile.id === id) || model.main?.id === id) { workbench.clearSelection(); openStored(id); } else workbench.focus(id);
    workbench.openScreen(id);
  };
  // A pushed screen is a tile's conversation; a screen whose tile is gone leaves the list showing.
  const screen = workbench.screen;
  const shown = panes.filter(pane => pane.id === screen).map(pane => ({ ...pane, collapsed: false, selected: true }));
  const pushed = shown.length > 0;
  return <div className="lab-workbench-phone" data-pushed={pushed || undefined} data-workbench-screen={pushed ? screen : 'home'}>
    {!pushed ? <WorkbenchOverview name={name} model={model} {...(directory?.chief?.(botId).current ? { chief: directory.chief(botId).current! } : {})} staff={directory?.staff?.(botId) ?? []} pictureOf={id => actions.bots.find(bot => bot.botId === id)?.picture}
      section={section} onSection={setSection}
      ledger={<WorkbenchLedger botId={botId} heading={false} canOpenOwner={id => !!target(id)}
        onOpenOwner={id => { const found = target(id); if (found?.kind === 'tile') openTile(found.id); else if (found) void actions.openWorkbench(found.botId); }} />}
      onOpenTile={openTile} onOpenAnswer={openTile}
      onOpenWorkbench={id => void actions.openWorkbench(id)} onOpenChat={() => void actions.openChat(botId)} />
    : <>
      <Button variant="plain" className="lab-workbench-back" onClick={workbench.back}>‹ {name}</Button>
      <SessionDockRail compact primaryGroups={shown} onSelectPrimaryGroup={() => {}} />
    </>}
  </div>;
}
