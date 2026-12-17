import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { RemoteChainClient } from '@orchardworks/agent-client';
import { costWords } from '@orchardworks/agent-client';
import type { ChainAction, ModelRates, UnattendedBudget, UnattendedView } from '@orchardworks/agent-remote-protocol';
import { Button, DataTable, EmptyState, Field, MoneyInput, NumberInput, SaveBar, Stat, StatStrip, TextInput } from '@orchardworks/agent-client-web/primitives';
import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import { workspaceFetch } from '../../kernel/workspace-access.js';
import { dateLocale, replyTime } from '../../kernel/reply-time.js';
import { BackgroundModelSettings } from './BackgroundModelSettings.js';
import { SettingsBody, SettingsFields, SettingsForm, SettingsLoading, SettingsNote, SettingsRow, SettingsSection, SwitchRow } from '../../ui/SettingsRow.js';

type SetUnattended = Extract<ChainAction, { action: 'set_unattended' }>['patch'];
const REFRESH_MS = 15_000;
const BUDGET_FIELDS = ['perDay', 'perMonth', 'runsPerDay'] as const;
type Form = 'budget' | 'prices' | 'basics';
const RATE_FIELDS = ['input', 'cacheWrite', 'cacheRead', 'output'] as const;

/**
 * Unattended work (routines design 10.2): the pause switch, the budget in estimated cost, what was used today and this month by bot,
 * the provider usage limits that stand, the price table the estimate uses, and the time zone and absence. Costs are "≈ $", API-equivalent.
 * Each block is its own section of Settings.
 */
export function UnattendedSettings({ baseUrl, client: given }: { baseUrl: string; client?: Pick<RemoteChainClient, 'list' | 'act'> }) {
  const t = useTranslate(), locale = useContext(LocaleContext);
  const client = useMemo(() => given ?? new RemoteChainClient(baseUrl, workspaceFetch), [given, baseUrl]);
  const [view, setView] = useState<{ unattended: UnattendedView; names: Record<string, string> }>();
  const [failed, setFailed] = useState(false), [busy, setBusy] = useState(false), [confirmed, setConfirmed] = useState<Form>();
  const load = useCallback(async () => { try { const next = await client.list(); if (next.unattended) setView({ unattended: next.unattended, names: next.names }); } catch { setFailed(true); } }, [client]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);
  const patch = async (change: SetUnattended, form?: Form) => {
    if (busy) return;
    setBusy(true); setFailed(false); setConfirmed(undefined);
    try { await client.act({ action: 'set_unattended', patch: change }); setConfirmed(form); } catch { setFailed(true); } finally { setBusy(false); await load(); }
  };
  const title = t('routines.unattended.title');
  if (!view) return failed ? <SettingsSection title={title}><SettingsNote tone="danger">{t('routines.unattended.failed')}</SettingsNote></SettingsSection> : <SettingsLoading title={title} />;
  const { unattended: state } = view, settings = state.settings;
  const name = (bot: string) => view.names[bot] ?? bot.slice(0, 10);
  const money = (usd: number) => costWords(usd, locale);
  const usage = (period: 'today' | 'month') => ({ ...state[period], rows: Object.entries(state[period].bots).map(([bot, row]) => ({ bot, ...row })) });
  const periods = (['today', 'month'] as const).map(period => ({ period, ...usage(period) }));
  const runs = (count: number) => t('routines.unattended.usage.runs', { count });
  return <>
    <SettingsSection title={title}>
      <SettingsNote>{t('routines.unattended.hint')}</SettingsNote>
      <SwitchRow label={t('routines.unattended.pause')} hint={t('routines.unattended.pauseHint')} checked={!!settings.paused} onChange={paused => void patch({ paused })} />
      <SwitchRow label={t('library.review.account')} hint={t('library.review.account.hint')} checked={settings.reflection !== false} onChange={reflection => void patch({ reflection })} />
      {state.absent ? <SettingsNote tone="warning">{t('routines.unattended.absent')}</SettingsNote> : null}
      {state.tripped.map(item => <SettingsNote key={`${item.scope}:${item.period}`} tone="warning"
        action={item.period === 'day' ? <Button size="small" disabled={busy} onClick={() => void patch({ allowMoreToday: 5 })}>{t('routines.unattended.allowMore', { amount: '$5' })}</Button> : undefined}>
        {t('routines.unattended.tripped', { scope: item.scope === 'account' ? t('routines.unattended.tripped.account') : name(item.scope), period: t(`routines.unattended.tripped.${item.period}` as const) })}</SettingsNote>)}
      {failed ? <SettingsNote tone="danger">{t('routines.unattended.failed')}</SettingsNote> : null}
    </SettingsSection>
    {state.backgroundModels ? <BackgroundModelSettings choices={state.backgroundModels} settings={settings} busy={busy} choose={(provider, model) => void patch({ backgroundModels: { [provider]: model } })} /> : null}
    <Budget key={JSON.stringify(settings.budget ?? {})} saved={settings.budget ?? {}} busy={busy} confirmed={confirmed === 'budget'} save={budget => void patch({ budget }, 'budget')} />
    <SettingsSection title={t('routines.unattended.usage')}>
      <SettingsBody>
        <StatStrip label={t('routines.unattended.usage')}>
          {periods.map(item => <Stat key={item.period} label={t(`routines.unattended.usage.${item.period}` as const)} value={money(item.usd)}
            hint={runs(item.rows.reduce((sum, row) => sum + row.runs, 0))} />)}
        </StatStrip>
      </SettingsBody>
      {periods.map(item => item.rows.length
        ? <SettingsBody key={item.period}><h4 className="lab-setting-subtitle">{t(`routines.unattended.usage.${item.period}` as const)}</h4><DataTable caption={t(`routines.unattended.usage.${item.period}` as const)} rows={item.rows} rowKey={row => row.bot}
          columns={[{ key: 'bot', header: t('routines.unattended.usage.bot'), render: row => name(row.bot) },
            { key: 'cost', header: t('routines.unattended.usage.cost'), numeric: true, render: row => money(row.usd) },
            { key: 'tokens', header: t('routines.unattended.usage.tokens'), numeric: true, render: row => row.tokens.toLocaleString(locale) },
            { key: 'runs', header: t('routines.unattended.usage.runsHead'), numeric: true, render: row => runs(row.runs) }]} /></SettingsBody>
        : <SettingsBody key={item.period}><EmptyState title={t(`routines.unattended.usage.${item.period}` as const)} description={t('routines.unattended.usage.empty')} /></SettingsBody>)}
    </SettingsSection>
    {state.limits.length ? <SettingsSection title={t('routines.unattended.limits')}>
      {state.limits.map(limit => {
        const provider = limit.provider.split('/')[1] ?? limit.provider;
        return <SettingsRow key={limit.provider} label={limit.resetsAt !== undefined ? t('routines.unattended.limit', { provider, when: replyTime(limit.resetsAt, undefined, dateLocale(locale), t) }) : t('routines.unattended.limit.unknown', { provider })} />;
      })}
    </SettingsSection> : null}
    <Prices prices={settings.prices ?? {}} unpriced={state.unpriced} busy={busy} save={prices => void patch({ prices })} />
    <Basics key={`${settings.timeZone ?? ''}:${settings.absenceDays ?? ''}`} zone={state.timeZone} absenceDays={settings.absenceDays ?? 14} busy={busy} confirmed={confirmed === 'basics'} save={basics => void patch(basics, 'basics')} />
  </>;
}

function Budget({ saved, busy, confirmed, save }: { saved: UnattendedBudget; busy: boolean; confirmed: boolean; save(budget: UnattendedBudget | null): void }) {
  const t = useTranslate();
  const initial = () => Object.fromEntries(BUDGET_FIELDS.map(key => [key, saved[key] === undefined ? '' : String(saved[key])]));
  const [draft, setDraft] = useState<Record<string, string>>(initial);
  const next: UnattendedBudget = Object.fromEntries(BUDGET_FIELDS.flatMap(key => { const value = Number(draft[key]); return draft[key] !== '' && Number.isFinite(value) && value > 0 ? [[key, key === 'runsPerDay' ? Math.floor(value) : value]] : []; }));
  const changed = BUDGET_FIELDS.some(key => next[key] !== saved[key]);
  const edit = (key: string) => (event: { target: { value: string } }) => setDraft(current => ({ ...current, [key]: event.target.value }));
  const commit = () => { if (changed && !busy) save(Object.keys(next).length ? next : null); };
  return <SettingsSection title={t('routines.unattended.budget')}>
    <SettingsNote>{t('routines.unattended.budget.hint')}</SettingsNote>
    <SettingsForm label={t('routines.unattended.budget')} onSubmit={commit}>
      <SettingsFields>
        <Field label={t('routines.unattended.perDay')}><MoneyInput currency="≈ $" value={draft.perDay ?? ''} onChange={edit('perDay')} /></Field>
        <Field label={t('routines.unattended.perMonth')}><MoneyInput currency="≈ $" value={draft.perMonth ?? ''} onChange={edit('perMonth')} /></Field>
        <Field label={t('routines.unattended.runsPerDay')}><NumberInput integer value={draft.runsPerDay ?? ''} onChange={edit('runsPerDay')} /></Field>
      </SettingsFields>
      <SaveBar dirty={changed} saving={busy} saved={confirmed} onSave={commit} onDiscard={() => setDraft(initial())}
        saveLabel={t('routines.unattended.save')} savedLabel={t('routines.unattended.saved')} discardLabel={t('common.discard')} />
    </SettingsForm>
  </SettingsSection>;
}

const BLANK_RATES = { input: '', cacheWrite: '', cacheRead: '', output: '' };
function Prices({ prices, unpriced, busy, save }: { prices: Record<string, ModelRates>; unpriced: readonly string[]; busy: boolean; save(prices: Record<string, ModelRates | null>): void }) {
  const t = useTranslate();
  const [model, setModel] = useState(''), [rates, setRates] = useState<Record<string, string>>(BLANK_RATES);
  const parsed = Object.fromEntries(RATE_FIELDS.map(key => [key, Number(rates[key])])) as ModelRates;
  const valid = !!model.trim() && RATE_FIELDS.every(key => rates[key] !== '' && Number.isFinite(parsed[key]) && parsed[key] >= 0);
  const add = () => { if (valid && !busy) { save({ [model.trim()]: parsed }); setModel(''); setRates(BLANK_RATES); } };
  const rows = Object.entries(prices).map(([id, row]) => ({ id, ...row }));
  const caption = t('routines.unattended.prices');
  return <SettingsSection title={caption}>
    <SettingsNote>{t('routines.unattended.prices.hint')}</SettingsNote>
    {unpriced.length ? <SettingsNote tone="info">{t('routines.unattended.unpriced', { models: unpriced.join(', ') })}</SettingsNote> : null}
    <SettingsBody>
      {rows.length ? <DataTable caption={caption} rows={rows} rowKey={row => row.id} actionsLabel={t('routines.unattended.price.actions')}
        columns={[{ key: 'id', header: t('routines.unattended.price.model') },
          ...RATE_FIELDS.map(key => ({ key, header: t(`routines.unattended.price.${key}` as const), numeric: true, render: (row: { id: string } & ModelRates) => `$${row[key]}` }))]}
        rowActions={row => <Button size="small" variant="destructive" disabled={busy} aria-label={t('routines.unattended.price.remove', { model: row.id })} onClick={() => save({ [row.id]: null })}>{t('routines.delete')}</Button>} />
        : <EmptyState title={t('routines.unattended.prices.empty')} />}
    </SettingsBody>
    <SettingsForm onSubmit={add}>
      <Field label={t('routines.unattended.price.model')}><TextInput value={model} maxLength={256} onChange={event => setModel(event.target.value)} /></Field>
      <SettingsFields>
        {RATE_FIELDS.map(key => <Field key={key} label={t(`routines.unattended.price.${key}` as const)}>
          <MoneyInput value={rates[key] ?? ''} onChange={event => setRates(current => ({ ...current, [key]: event.target.value }))} /></Field>)}
      </SettingsFields>
      <div><Button type="submit" variant="primary" disabled={busy || !valid}>{t('routines.unattended.price.add')}</Button></div>
    </SettingsForm>
  </SettingsSection>;
}

function Basics({ zone, absenceDays, busy, confirmed, save }: { zone: string; absenceDays: number; busy: boolean; confirmed: boolean; save(change: SetUnattended): void }) {
  const t = useTranslate();
  const [draftZone, setZone] = useState(zone), [days, setDays] = useState(String(absenceDays));
  const zones = useMemo(() => typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [], []);
  const goodZone = zones.length === 0 || zones.includes(draftZone) || draftZone === 'UTC';
  const number = Number.parseInt(days, 10), goodDays = Number.isInteger(number) && number >= 0 && number <= 365;
  const changed = draftZone !== zone || number !== absenceDays;
  const commit = () => { if (changed && goodZone && goodDays && !busy) save({ timeZone: draftZone, absenceDays: number }); };
  return <SettingsSection title={t('routines.unattended.basics')}>
    <SettingsForm label={t('routines.unattended.basics')} onSubmit={commit}>
      <SettingsFields>
        <Field label={t('routines.unattended.timeZone')} hint={t('routines.unattended.timeZone.hint')} error={goodZone ? undefined : t('routines.unattended.timeZone.invalid')}>
          <TextInput list="lab-time-zones" value={draftZone} onChange={event => setZone(event.target.value)} /></Field>
        <Field label={t('routines.unattended.absenceDays')} hint={t('routines.unattended.absenceDays.hint')} error={goodDays ? undefined : t('routines.unattended.absenceDays.invalid')}>
          <NumberInput integer suffix={t('routines.unattended.absenceDays.unit')} value={days} onChange={event => setDays(event.target.value)} /></Field>
      </SettingsFields>
      <datalist id="lab-time-zones">{zones.map(item => <option key={item} value={item} />)}</datalist>
      <SaveBar dirty={changed} saving={busy} saved={confirmed} onSave={commit} onDiscard={() => { setZone(zone); setDays(String(absenceDays)); }}
        saveLabel={t('routines.unattended.save')} savedLabel={t('routines.unattended.saved')} discardLabel={t('common.discard')} />
    </SettingsForm>
  </SettingsSection>;
}
