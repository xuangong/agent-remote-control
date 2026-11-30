import { Badge, Button } from '@orchardworks/agent-client-web/primitives';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import '../../features/windows/bot-workbench.css';

interface BotChip { readonly botId: string; readonly name: string }
/** The bot workbench's header: whose it is, what needs the person, its chief and staff for switching, and the ledger. */
export function WorkbenchHeader({ name, needsYou, working, chief, staff, ledgerOpen, onOpenWorkbench, onOpenChat, onFocusNeedsYou, onToggleLedger }: {
  name: string; needsYou: number; working: number; chief?: BotChip; staff: readonly BotChip[]; ledgerOpen: boolean;
  onOpenWorkbench(botId: string): void; onOpenChat(): void; onFocusNeedsYou(): void; onToggleLedger(): void;
}) {
  const t = useTranslate();
  return <header className="lab-workbench-header" aria-label={t('windows.workbench.header', { name })}>
    <h2 className="lab-workbench-header-name">{name}</h2>
    {needsYou ? <Button size="small" data-attention="" onClick={onFocusNeedsYou}>{t('windows.workbench.needsYou', { count: needsYou })}</Button> : null}
    {working ? <Badge tone="brand" label={t('windows.workbench.working', { count: working })} /> : null}
    {chief || staff.length ? <ul className="lab-workbench-chips" aria-label={t('windows.workbench.staff')}>
      {chief ? <li><Button size="small" title={t('windows.workbench.openStaff', { name: chief.name })} onClick={() => onOpenWorkbench(chief.botId)}>{t('windows.workbench.chief', { name: chief.name })}</Button></li> : null}
      {staff.map(bot => <li key={bot.botId}><Button size="small" title={t('windows.workbench.openStaff', { name: bot.name })} onClick={() => onOpenWorkbench(bot.botId)}>{bot.name}</Button></li>)}
    </ul> : null}
    <div className="lab-workbench-header-actions">
      <Button size="small" onClick={onOpenChat}>{t('windows.workbench.openChat')}</Button>
      <Button size="small" aria-pressed={ledgerOpen} onClick={onToggleLedger}>{t('windows.workbench.ledger')}</Button>
    </div>
  </header>;
}
