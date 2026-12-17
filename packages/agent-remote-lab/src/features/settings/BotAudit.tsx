import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { RemoteChainClient, watchSignalledList } from '@orchardworks/agent-client';
import type { BotChain, ChainAction, ChainThresholds, ChainView } from '@orchardworks/agent-remote-protocol';
import { Button, EmptyState, Field, NumberInput, SaveBar } from '@orchardworks/agent-client-web/primitives';
import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import { markChainsSeen, observeChains } from '../../kernel/chain-alerts.js';
import { workspaceFetch } from '../../kernel/workspace-access.js';
import { dateLocale, replyTime } from '../../kernel/reply-time.js';
import { SettingsBody, SettingsFields, SettingsForm, SettingsItem, SettingsList, SettingsLoading, SettingsNote, SettingsSection } from '../../ui/SettingsRow.js';

const REFRESH_MS = 10_000;

/**
 * The audit (bots design 7): each chain the person's inputs and the bots' timers set off, newest first, with what it did, and the
 * person's decisions on it: stop it, stop one bot's part, pause or resume a standing bot, and revoke what the person allowed for the rest of a chain (plan 9d). It refreshes while
 * the page is visible. The thresholds and the chains are two sections of Settings.
 */
export function BotAudit({ baseUrl, client: given }: { baseUrl: string; client?: Pick<RemoteChainClient, 'list' | 'act'> }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  const client = useMemo(() => given ?? new RemoteChainClient(baseUrl, workspaceFetch), [baseUrl, given]);
  const [view, setView] = useState<ChainView>();
  const [failed, setFailed] = useState(false), [busy, setBusy] = useState(false), [confirmed, setConfirmed] = useState(false);
  // What the audit shows is seen: the chains that passed a threshold stop marking their bots and counting on Settings.
  const load = useCallback(async () => { try { const next = await client.list(); setView(next); observeChains(baseUrl, next.chains); markChainsSeen(baseUrl); } catch { setFailed(true); } }, [client, baseUrl]);
  // Read now, then when the chains changed (a Relay that signals changes) or every REFRESH_MS while visible.
  useEffect(() => watchSignalledList('chains', load, REFRESH_MS), [load]);
  const act = async (action: ChainAction, then?: () => void) => {
    if (busy) return;
    setBusy(true); setFailed(false); setConfirmed(false);
    try { await client.act(action); then?.(); } catch { setFailed(true); } finally { setBusy(false); await load(); }
  };
  const title = t('settings.audit');
  if (!view) return failed ? <SettingsSection title={title}><SettingsNote tone="danger">{t('client.error.auditUnavailable')}</SettingsNote></SettingsSection> : <SettingsLoading title={title} />;
  const name = (bot: string) => view.names[bot] ?? bot.slice(0, 10);
  const cause = (chain: BotChain) => t(`settings.audit.cause.${chain.cause}`, { bot: name(chain.bot) });
  const passed = (chain: BotChain) => chain.passed?.length ? t('settings.audit.passed', { what: chain.passed.map(item => t(`settings.audit.threshold.${item}`)).join(', ') }) : undefined;
  const button = (label: string, action: ChainAction, destructive = false) => <Button size="small" variant={destructive ? 'destructive' : 'secondary'} disabled={busy} onClick={() => void act(action)}>{label}</Button>;
  return <>
    <Thresholds key={JSON.stringify(view.thresholds)} saved={view.thresholds} busy={busy} confirmed={confirmed} save={thresholds => void act({ action: 'set_thresholds', thresholds }, () => setConfirmed(true))} />
    <SettingsSection title={title}>
      <SettingsNote>{t('settings.audit.hint')}</SettingsNote>
      {view.chains.length ? <SettingsList label={title}>{view.chains.map(chain => <SettingsItem key={chain.id} title={cause(chain)}
        meta={[replyTime(chain.updatedAt, undefined, dateLocale(locale), t), chain.stopped !== undefined ? t('settings.audit.stopped') : undefined, passed(chain),
          t('settings.audit.counts', { messages: chain.messages, turns: chain.turns, created: chain.created, subSessions: chain.subSessions ?? 0, depth: chain.depth, tokens: chain.usage.tokens.toLocaleString(locale) })].filter(Boolean).join(' · ')}
        actions={chain.stopped === undefined ? button(t('settings.audit.stop'), { action: 'stop', chainId: chain.id }, true) : undefined}>
        {chain.approvals?.length ? <ul className="lab-setting-sublist" aria-label={t('settings.audit.approvals')}>
          {chain.approvals.map(approval => <li key={approval.cwd}>
            <span className="lab-setting-sublist-text"><span>{t('settings.audit.approval', { folder: approval.cwd })}</span>
              <small>{[replyTime(approval.at, undefined, dateLocale(locale), t), t('settings.audit.approvalApplied', { count: approval.applied })].join(' · ')}</small></span>
            {button(t('settings.audit.revoke'), { action: 'revoke_approval', chainId: chain.id, cwd: approval.cwd })}
          </li>)}
        </ul> : null}
        <ul className="lab-setting-sublist" aria-label={cause(chain)}>{chain.bots.map(bot => {
          const paused = view.paused.includes(bot);
          return <li key={bot}><span className="lab-setting-sublist-text"><span>{name(bot)}</span>{paused ? <small>{t('settings.audit.paused')}</small> : null}</span>
            <span className="lab-setting-item-actions">
              {chain.stopped === undefined && !chain.stoppedBots?.includes(bot) ? button(t('settings.audit.stopBot', { bot: name(bot) }), { action: 'stop_bot', chainId: chain.id, botId: bot }) : null}
              {button(t(paused ? 'settings.audit.resume' : 'settings.audit.pause', { bot: name(bot) }), { action: paused ? 'resume_bot' : 'pause_bot', botId: bot })}
            </span></li>;
        })}</ul>
      </SettingsItem>)}</SettingsList>
        : <SettingsBody><EmptyState title={t('settings.audit.empty')} /></SettingsBody>}
      {failed ? <SettingsNote tone="danger">{t('settings.audit.failed')}</SettingsNote> : null}
    </SettingsSection>
  </>;
}

const THRESHOLDS = ['tokens', 'depth', 'minutes'] as const;
/** The person's thresholds: a number each, or empty for none. */
function Thresholds({ saved, busy, confirmed, save }: { saved: ChainThresholds; busy: boolean; confirmed: boolean; save(thresholds: ChainThresholds): void }) {
  const t = useTranslate();
  const initial = () => Object.fromEntries(THRESHOLDS.map(key => [key, saved[key] === undefined ? '' : String(saved[key])]));
  const [draft, setDraft] = useState<Record<string, string>>(initial);
  const next: ChainThresholds = Object.fromEntries(THRESHOLDS.flatMap(key => { const value = Number.parseInt(draft[key] ?? '', 10); return value > 0 ? [[key, value]] : []; }));
  const changed = THRESHOLDS.some(key => next[key] !== saved[key]);
  const commit = () => { if (changed && !busy) save(next); };
  return <SettingsSection title={t('settings.audit.thresholds')}>
    <SettingsNote>{t('settings.audit.thresholds.hint')}</SettingsNote>
    <SettingsForm label={t('settings.audit.thresholds')} onSubmit={commit}>
      <SettingsFields>
        {THRESHOLDS.map(key => <Field key={key} label={t(`settings.audit.threshold.${key}`)}>
          <NumberInput integer value={draft[key] ?? ''} onChange={event => setDraft(current => ({ ...current, [key]: event.target.value }))} /></Field>)}
      </SettingsFields>
      <SaveBar dirty={changed} saving={busy} saved={confirmed} onSave={commit} onDiscard={() => setDraft(initial())}
        saveLabel={t('common.save')} savedLabel={t('common.saved')} discardLabel={t('common.discard')} />
    </SettingsForm>
  </SettingsSection>;
}
