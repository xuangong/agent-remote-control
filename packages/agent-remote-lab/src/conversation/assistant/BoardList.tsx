import { useContext, useState, type FormEvent } from 'react';
import { errorWords } from '@orchardworks/agent-client';
import { BOARD_ITEM_CONFLICT, BOARD_BRIEF_LIMIT, BOARD_PLAN_LIMIT, boardItemOpen, type Board, type BoardItemEdit, type BoardItem, type BoardOverwrite, type BoardWriteResult } from '@orchardworks/agent-remote-protocol';
import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import { dateLocale, replyTime } from '../../kernel/reply-time.js';
import { Badge, Button, Notice, Field, Select, TextArea, TextInput, type BadgeTone } from '@orchardworks/agent-client-web/primitives';
import { IconButton } from '../../ui/IconButton.js';
import { DetailsEmpty } from './details-kit.js';
import { boardTree, itemEdit, type BoardChoice, type BoardNode } from './board-model.js';

type Translate = ReturnType<typeof useTranslate>;
const STATUSES = ['open', 'working', 'waiting', 'done', 'cancelled'] as const;
const STATUS_TONE: Readonly<Record<BoardItem['status'], BadgeTone>> = { open: 'neutral', working: 'brand', waiting: 'warning', done: 'success', cancelled: 'neutral' };
const revealError = (node: HTMLDivElement | null) => node?.scrollIntoView?.({ block: 'nearest' });
const clip = (text: string) => text.length > 60 ? `${text.slice(0, 59)}…` : text;

/**
 * A standing bot's board (bots plan 8g): the plan note with its changes and whys, then the open items as a tree by parent, finished
 * ones folded under Done. An item assigned to a standing staff bot opens into that bot's board, read only, one level. The person edits
 * items and the plan note in place; an item edit stays bound to the snapshot that opened the form.
 */
export function BoardList({ choice }: { choice: BoardChoice }) {
  const t = useTranslate();
  const [notice, setNotice] = useState<readonly string[]>([]), [error, setError] = useState<string>(), [pending, setPending] = useState(false);
  const save: Save = choice.save && (async (edit, writer = choice.save) => {
    setPending(true); setError(undefined); setNotice([]);
    try { const result = await writer!(edit); setNotice(overwritten(result, choice, t)); return true; }
    catch (reason) { setError(reason instanceof Error && reason.message === BOARD_ITEM_CONFLICT ? t('details.boardConflict') : errorWords(reason, t, 'details.boardSaveFailed')); return false; }
    finally { setPending(false); }
  });
  return <div className="lab-board">
    <PlanNote board={choice.board} choice={choice} save={save} pending={pending} />
    <BoardTree board={choice.board} choice={choice} ownerName={t('details.boardSelf')} save={save} pending={pending} depth={0} />
    {save ? <NewItem board={choice.board} choice={choice} ownerName={t('details.boardSelf')} save={save} pending={pending} /> : null}
    {choice.previous?.map(({ id, board }) => <details key={id} className="lab-board-done" data-previous-board="">
      <summary>{t('details.boardPrevious')}</summary>
      <PlanNote board={board} choice={choice} save={undefined} pending={false} />
      <BoardTree board={board} choice={{ name: choice.name, board, choices: [], historical: true }} ownerName={t('details.boardSelf')} save={undefined} pending={false} depth={0} />
      {board.archive?.map(item => <p key={item.key} className="lab-board-text">#{item.key} {item.title} · {t(`details.boardStatus.${item.status}`)}{item.result ? ' · ' + item.result : ''}</p>)}
    </details>)}
    {notice.map(line => <Notice key={line} tone="warning" className="lab-board-notice">{line}</Notice>)}
    {error ? <div ref={revealError}><Notice tone="danger" className="lab-board-notice">{error}</Notice></div> : null}
  </div>;
}

type Save = ((edit: Parameters<NonNullable<BoardChoice['save']>>[0], writer?: BoardChoice['save']) => Promise<boolean>) | undefined;

/** What a stale edit replaced, one line each, from the Relay's answer. */
function overwritten(result: BoardWriteResult, choice: BoardChoice, t: Translate): string[] {
  const words = (value: unknown, field: BoardOverwrite['field']): string => field === 'status' ? t(`details.boardStatus.${value as BoardItem['status']}`)
    : field === 'assignee' ? (value === 'self' ? t('details.boardSelf') : choice.name(String(value))) : field === 'links' ? String((value as unknown[]).length) : clip(String(value ?? ''));
  return [...result.items.flatMap(item => item.overwrote ?? []), ...result.plan?.overwrote ?? []].map(over => t('details.boardOverwrote', {
    field: t(`details.boardField.${over.field}`), was: `“${words(over.was, over.field)}”`, by: over.by === 'person' ? t('details.boardYou') : choice.name(over.by) }));
}

/** A new item the person adds: a title, and optionally who does it, a brief and the item it belongs under. */
function NewItem({ board, choice, ownerName, save, pending }: { board: Board; choice: BoardChoice; ownerName: string; save: NonNullable<Save>; pending: boolean }) {
  const t = useTranslate();
  const [form, setForm] = useState<{ title: string; assignee: string; brief: string; parent: string }>();
  const parents = board.items.filter(item => boardItemOpen(item.status));
  async function submit(event: FormEvent) {
    event.preventDefault();
    const title = form?.title.trim(), brief = form?.brief.trim();
    if (!form || !title) return;
    const item: BoardItemEdit = { title, ...form.assignee !== 'self' ? { assignee: form.assignee } : {}, ...brief ? { brief } : {}, ...form.parent ? { parent: Number(form.parent) } : {} };
    if (await save({ items: [item] })) setForm(undefined);
  }
  if (!form) return <div className="lab-details-body"><Button size="small" onClick={() => setForm({ title: '', assignee: 'self', brief: '', parent: '' })}>{t('details.boardNew')}</Button></div>;
  return <form onSubmit={event => void submit(event)} className="lab-board-form lab-details-body" aria-label={t('details.boardNew')} data-board-new>
    <Field label={t('details.boardTitle')}><TextInput maxLength={120} value={form.title} onChange={event => setForm({ ...form, title: event.target.value })} /></Field>
    <Field label={t('details.boardAssign')}><Select value={form.assignee} onChange={event => setForm({ ...form, assignee: event.target.value })}>
      {[{ botId: 'self', name: ownerName }, ...choice.choices].map(bot => <option key={bot.botId} value={bot.botId}>{bot.name}</option>)}</Select></Field>
    <Field label={t('details.boardBriefField')}><TextArea rows={3} maxRows={8} maxLength={BOARD_BRIEF_LIMIT} value={form.brief} onChange={event => setForm({ ...form, brief: event.target.value })} /></Field>
    {parents.length ? <Field label={t('details.boardParent')}><Select value={form.parent} onChange={event => setForm({ ...form, parent: event.target.value })}>
      <option value="">{t('details.boardNoParent')}</option>{parents.map(item => <option key={item.key} value={item.key}>{item.title}</option>)}</Select></Field> : null}
    <span className="lab-details-actions">
      <Button type="submit" variant="primary" size="small" disabled={pending || !form.title.trim()}>{t('details.boardCreate')}</Button>
      <Button variant="plain" size="small" onClick={() => setForm(undefined)}>{t('details.boardDiscard')}</Button>
    </span>
  </form>;
}

function PlanNote({ board, choice, save, pending }: { board: Board; choice: BoardChoice; save: Save; pending: boolean }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  const [editing, setEditing] = useState<{ text: string; why: string }>();
  const plan = board.plan;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!editing || !save || !editing.text.trim() || !editing.why.trim()) return;
    if (await save({ plan: { text: editing.text.trim(), why: editing.why.trim(), ...plan ? { version: plan.version } : {} } })) setEditing(undefined);
  }
  return <section className="lab-board-plan lab-details-body" aria-label={t('details.boardPlan')} data-board-plan>
    <h4 className="lab-details-subtitle">{t('details.boardPlan')}</h4>
    {editing ? <form onSubmit={event => void submit(event)} className="lab-board-form">
      <Field label={t('details.boardPlanText')}><TextArea rows={4} maxRows={10} maxLength={BOARD_PLAN_LIMIT} value={editing.text} onChange={event => setEditing({ ...editing, text: event.target.value })} /></Field>
      <Field label={t('details.boardPlanWhy')}><TextInput maxLength={200} value={editing.why} onChange={event => setEditing({ ...editing, why: event.target.value })} /></Field>
      <span className="lab-details-actions">
        <Button type="submit" variant="primary" size="small" disabled={pending || !editing.text.trim() || !editing.why.trim()}>{t('details.boardPlanSave')}</Button>
        <Button variant="plain" size="small" onClick={() => setEditing(undefined)}>{t('details.boardDiscard')}</Button>
      </span>
    </form> : <>
      {plan ? <p className="lab-board-text">{plan.text}</p> : <p className="lab-board-meta">{t('details.boardPlanEmpty')}</p>}
      {plan?.changes.length ? <details className="lab-board-changes"><summary>{t('details.boardPlanChanges', { count: plan.changes.length })}</summary>
        <ol>{[...plan.changes].reverse().map((change, index) => <li key={index}>{t('details.boardChange', { time: replyTime(change.at, undefined, dateLocale(locale), t), by: change.by === 'person' ? t('details.boardYou') : choice.name(change.by), why: change.why })}</li>)}</ol></details> : null}
      {save ? <div><Button size="small" onClick={() => setEditing({ text: plan?.text ?? '', why: '' })}>{plan ? t('details.boardPlanEdit') : t('details.boardPlanAdd')}</Button></div> : null}
    </>}
  </section>;
}

interface TreeProps { board: Board; choice: BoardChoice; ownerName: string; save: Save; pending: boolean; depth: number }

function BoardTree({ board, choice, ownerName, save, pending, depth }: TreeProps) {
  const t = useTranslate();
  const { roots, finished } = boardTree(board.items);
  const rows = (nodes: readonly BoardNode[]) => <ul className="lab-details-rows lab-board-items">{nodes.map(node => <ItemRow key={node.item.key} node={node} choice={choice} ownerName={ownerName} save={save} pending={pending} depth={depth} />)}</ul>;
  return <>
    {roots.length ? rows(roots) : <DetailsEmpty>{t('details.boardEmpty')}</DetailsEmpty>}
    {finished.length ? <details className="lab-board-done"><summary>{t('details.boardDone', { count: finished.length })}</summary>
      {rows(finished.map(item => ({ item, children: [] })))}</details> : null}
  </>;
}

function ItemRow({ node, choice, ownerName, save, pending, depth }: Omit<TreeProps, 'board'> & { node: BoardNode }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  const { item } = node;
  const [open, setOpen] = useState(false), [editing, setEditing] = useState<{ original: BoardItem; writer: BoardChoice['save']; title: string; status: BoardItem['status']; assignee: string; brief: string }>();
  const doer = item.assignee === 'self' ? undefined : item.assignee;
  const doerName = doer ? choice.name(doer) : ownerName;
  const staff = depth === 0 && doer ? choice.staffBoard?.(doer) : undefined;
  const form = editing && itemEdit(editing.original, editing);
  const finished = item.status === 'done' || item.status === 'cancelled';
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (form && editing?.writer && save && await save({ items: [form] }, editing.writer)) setEditing(undefined);
  }
  const assignees = [{ botId: 'self', name: ownerName }, ...choice.choices, ...doer && !choice.choices.some(bot => bot.botId === doer) ? [{ botId: doer, name: doerName }] : []];
  return <li data-board-item={item.key} data-status={item.status}>
    <div className="lab-board-line">
      <span className="lab-board-title">{choice.historical ? `#${item.key} ` : null}{item.title}</span>
      <IconButton className="lab-board-toggle" icon="chevron-down" label={t('details.boardMore', { title: item.title })} aria-expanded={open} onClick={() => setOpen(value => !value)} />
    </div>
    <div className="lab-board-state"><Badge tone={STATUS_TONE[item.status]} label={item.awaitingPlan ? t('details.boardAwaitingPlan') : t(`details.boardStatus.${item.status}`)}  className="lab-board-status" />
      <span className="lab-board-meta">{t('details.boardAssignee', { name: doerName })} · {replyTime(item.updatedAt, undefined, dateLocale(locale), t)}</span></div>
    {item.links.length ? <ul className="lab-board-links" aria-label={t('details.boardLinks')}>{item.links.map((link, index) => <li key={index}><code>{link.kind}: {link.kind === 'bot' ? choice.name(link.value) : link.value}</code></li>)}</ul> : null}
    {item.result ? <p className="lab-board-text">{t('details.boardResult', { text: item.result })}</p> : null}
    {item.report ? <p className="lab-board-text">{t('details.boardReport', { text: item.report })}</p> : null}
    {open ? <div className="lab-board-detail">
      <p className="lab-board-text">{item.brief ? t('details.boardBrief', { text: item.brief }) : t('details.boardNoBrief')}</p>
      {editing ? <form onSubmit={event => void submit(event)} className="lab-board-form">
        <Field label={t('details.boardTitle')}><TextInput maxLength={120} value={editing.title} onChange={event => setEditing({ ...editing, title: event.target.value })} /></Field>
        <Field label={t('details.boardStatusField')}><Select value={editing.status} onChange={event => setEditing({ ...editing, status: event.target.value as BoardItem['status'] })}>
          {STATUSES.map(status => <option key={status} value={status}>{t(`details.boardStatus.${status}`)}</option>)}</Select></Field>
        <Field label={t('details.boardAssign')}><Select value={editing.assignee} onChange={event => setEditing({ ...editing, assignee: event.target.value })}>
          {assignees.map(bot => <option key={bot.botId} value={bot.botId}>{bot.name}</option>)}</Select></Field>
        <Field label={t('details.boardBriefField')}><TextArea rows={3} maxRows={8} maxLength={BOARD_BRIEF_LIMIT} value={editing.brief} onChange={event => setEditing({ ...editing, brief: event.target.value })} /></Field>
        <span className="lab-details-actions">
          <Button type="submit" variant="primary" size="small" disabled={pending || !form}>{t('details.boardSave')}</Button>
          <Button variant="plain" size="small" onClick={() => setEditing(undefined)}>{t('details.boardDiscard')}</Button>
        </span>
      </form> : <span className="lab-details-actions">
        {doer && choice.canOpen?.(doer) ? <Button size="small" onClick={() => choice.open?.(doer)}>{t('details.boardOpenDoer', { name: doerName })}</Button> : null}
        {save ? <Button size="small" onClick={() => setEditing({ original: item, writer: choice.save, title: item.title, status: item.status, assignee: item.assignee, brief: item.brief ?? '' })}>{t('details.boardEdit')}</Button> : null}
        {save && !finished ? <Button size="small" variant="destructive" disabled={pending} onClick={() => void save({ items: [{ key: item.key, version: item.version, status: 'cancelled' }] })}>{t('details.boardCancel')}</Button> : null}
      </span>}
      {doer && depth === 0 ? <section className="lab-board-staff" aria-label={t('details.boardStaff', { name: doerName })} data-staff-board={doer}>
        <h4>{t('details.boardStaff', { name: doerName })}</h4>
        {staff ? <>
          <PlanNote board={staff} choice={choice} save={undefined} pending={false} />
          <BoardTree board={staff} choice={choice} ownerName={doerName} save={undefined} pending={false} depth={1} />
        </> : <p className="lab-board-meta">{t('details.boardStaffEmpty', { name: doerName })}</p>}
      </section> : null}
    </div> : null}
    {node.children.length ? <ul className="lab-details-rows lab-board-items lab-board-children">{node.children.map(child => <ItemRow key={child.item.key} node={child} choice={choice} ownerName={ownerName} save={save} pending={pending} depth={depth} />)}</ul> : null}
  </li>;
}
