import { useContext, useEffect, useRef, useState } from 'react';
import { MOVE_REFUSALS, type MoveRefusal, type MoveStatus, type MoveTarget } from '@orchardworks/agent-remote-protocol';
import { MoveRefused } from '@orchardworks/agent-client';
import { Dialog, Field, Notice, Select, TextInput } from '@orchardworks/agent-client-web/primitives';
import { LocaleContext, useTranslate, type MoveHost } from '@orchardworks/agent-client-web/react';
import { Button } from '../../ui/Button.js';
import { dateLocale, replyTime } from '../../kernel/reply-time.js';
import { DetailsBody } from './details-kit.js';
import { moveChecks } from './move-checks.js';

/** What the details need to move a standing bot (`bot-migration.md`, M17 to M19). */
export interface MoveChoice {
  readonly name: string;
  /** What the bot is doing now, as its presence says. */
  readonly activity: 'idle' | 'working' | 'needs_you';
  readonly hosts: readonly MoveHost[];
  status(): Promise<MoveStatus>;
  start(target: MoveTarget): Promise<MoveStatus>;
}
/** How often an open dialog reads a move under way again. */
export const MOVE_POLL_MS = 3000;
const under = (status: MoveStatus | undefined) => status?.move?.phase === 'checkpoint' || status?.move?.phase === 'moving';

/**
 * The details' "Computer" section: the bot's proposal to move, the move under way or the last one, when it may move again, and the
 * "Move to another computer…" action, which opens the move dialog.
 */
export function MoveSection({ move }: { move: MoveChoice }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  const [status, setStatus] = useState<MoveStatus>(), [open, setOpen] = useState(false);
  useEffect(() => {
    let live = true;
    move.status().then(next => { if (live) setStatus(next); }, () => undefined);
    return () => { live = false; };
  }, [move, open]);
  const hostName = (id: string) => move.hosts.find(host => host.id === id)?.name ?? id;
  const time = (at: number) => replyTime(at, undefined, dateLocale(locale), t);
  return <DetailsBody className="lab-move-section">
    {status?.proposal ? <Notice tone="info" className="lab-move-proposal" action={<Button size="small" onClick={() => setOpen(true)}>{t('move.proposal.review')}</Button>}>
      {t('move.proposal', { name: move.name, host: hostName(status.proposal.hostId), reason: status.proposal.reason })}</Notice> : null}
    {status?.move ? <p className="lab-move-phase" role="status" data-phase={status.move.phase}>{phaseWords(status, move.name, hostName, time, t)}</p> : null}
    {status?.nextMoveAt && !under(status) ? <p className="lab-move-next">{t('move.nextAt', { name: move.name, time: time(status.nextMoveAt) })}</p> : null}
    <Button size="small" className="lab-move-open" title={t('move.openHint')} onClick={() => setOpen(true)}>{t('move.open')}</Button>
    {open ? <MoveDialog move={move} {...(status ? { initial: status } : {})} onClose={() => setOpen(false)} /> : null}
  </DetailsBody>;
}

function phaseWords(status: MoveStatus, name: string, hostName: (id: string) => string, time: (at: number) => string, t: ReturnType<typeof useTranslate>): string {
  const move = status.move!;
  if (move.phase === 'checkpoint') return t('move.phase.checkpoint', { name, time: time(move.deadline ?? move.updatedAt) });
  if (move.phase === 'moving') return t('move.phase.moving', { name });
  if (move.phase === 'moved') return t('move.phase.moved', { name, host: hostName(move.target.hostId) });
  if (move.phase === 'not_ready') return t('move.phase.not_ready', { name, reason: move.reason ?? '…' });
  return t('move.phase.failed', { reason: move.reason ?? move.failure ?? '…' });
}

/**
 * Picks the computer, the agent and the folder, shows the checks the page can make, and asks the Relay; then follows the move: the bot's
 * checkpoint, the move, and how it ended. A refusal says why in the reader's language and leaves the form usable.
 */
export function MoveDialog({ move, initial, onClose }: { move: MoveChoice; initial?: MoveStatus; onClose(): void }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  const [status, setStatus] = useState<MoveStatus | undefined>(initial);
  const proposal = initial?.proposal;
  const others = move.hosts.filter(host => host.providers.length);
  const [hostId, setHostId] = useState(proposal?.hostId ?? others.find(host => host.id !== initial?.current.hostId && host.online)?.id ?? others[0]?.id ?? '');
  const host = move.hosts.find(item => item.id === hostId);
  const [providerId, setProviderId] = useState(proposal?.providerId ?? initial?.current.providerId ?? host?.providers[0]?.providerId ?? '');
  const [cwd, setCwd] = useState(proposal?.cwd ?? initial?.current.cwd ?? '');
  const [started, setStarted] = useState(false), [pending, setPending] = useState(false), [refused, setRefused] = useState<string>();
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => { if (initial) return; let current = true; move.status().then(next => { if (current) setStatus(next); }, () => undefined); return () => { current = false; }; }, [move, initial]);
  // A move under way is read again until it ends.
  useEffect(() => {
    if (!started || !under(status)) return;
    const timer = setTimeout(() => { move.status().then(next => { if (live.current) setStatus(next); }, () => undefined); }, MOVE_POLL_MS);
    return () => clearTimeout(timer);
  }, [started, status, move]);
  const offered = host?.providers ?? [];
  const chosenProvider = offered.some(provider => provider.providerId === providerId) ? providerId : offered[0]?.providerId ?? providerId;
  const checked = status ? moveChecks({ now: Date.now(), status, host, providerId: chosenProvider, activity: move.activity }) : undefined;
  const providerName = offered.find(provider => provider.providerId === chosenProvider)?.displayName ?? chosenProvider;
  const hostName = (id: string) => move.hosts.find(item => item.id === id)?.name ?? id;
  const time = (at: number) => replyTime(at, undefined, dateLocale(locale), t);
  const submit = async () => {
    if (pending || !cwd.trim()) return;
    setPending(true); setRefused(undefined);
    try { const next = await move.start({ hostId, providerId: chosenProvider, cwd: cwd.trim() }); if (live.current) { setStatus(next); setStarted(true); } }
    catch (error) {
      if (!live.current) return;
      const code = error instanceof MoveRefused ? error.code : undefined;
      setRefused(code && (MOVE_REFUSALS as readonly string[]).includes(code) ? t(`move.refusal.${code as MoveRefusal}`) : t('move.failed', { error: error instanceof Error ? error.message : '' }));
    } finally { if (live.current) setPending(false); }
  };
  const footer = started ? <Button onClick={onClose}>{t('move.close')}</Button> : <>
    <Button variant="plain" disabled={pending} onClick={onClose}>{t('move.cancel')}</Button>
    <Button variant="primary" disabled={pending || !checked || !!checked.refusal || !cwd.trim()} aria-busy={pending || undefined} data-move-confirm="" onClick={() => void submit()}>
      {pending ? t('move.starting', { name: move.name }) : t('move.confirm')}</Button>
  </>;
  return <Dialog open size="medium" title={t('move.title', { name: move.name })} onClose={() => { if (!pending) onClose(); }} footer={footer}>
    <div className="lab-move-dialog">
      {proposal && !started ? <Notice tone="info">{t('move.proposal', { name: move.name, host: hostName(proposal.hostId), reason: proposal.reason })}</Notice> : null}
      {started && status?.move ? <p className="lab-move-phase" role="status" data-phase={status.move.phase}>{phaseWords(status, move.name, hostName, time, t)}</p> : <>
        <Field label={t('move.host')}><Select value={hostId} disabled={pending} onChange={event => { setHostId(event.target.value); setRefused(undefined); }}>
          {others.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</Select></Field>
        <Field label={t('move.provider')}><Select value={chosenProvider} disabled={pending || !offered.length} onChange={event => { setProviderId(event.target.value); setRefused(undefined); }}>
          {offered.map(provider => <option key={provider.providerId} value={provider.providerId}>{provider.displayName}</option>)}</Select></Field>
        <Field label={t('move.folder')} hint={t('move.folderHint')}><TextInput value={cwd} disabled={pending} spellCheck={false} autoComplete="off" onChange={event => setCwd(event.target.value)} /></Field>
        <section className="lab-move-checks" aria-label={t('move.checks')}>
          <h3>{t('move.checks')}</h3>
          <ul>
            {checked?.checks.map(check => <li key={check.key} data-ok={check.ok ? 'true' : 'false'}>
              <span className="lab-move-check-mark" aria-hidden="true">{check.ok ? '✓' : '✕'}</span>
              {t(`move.check.${check.key}`, { host: host?.name ?? hostId, provider: providerName, name: move.name })}</li>)}
            <li data-ok="info"><span className="lab-move-check-mark" aria-hidden="true">→</span>{t('move.check.checkpoint', { name: move.name })}</li>
          </ul>
        </section>
        {checked?.refusal && !refused ? <Notice tone="warning" className="lab-move-refusal">{t(`move.refusal.${checked.refusal}`)}</Notice> : null}
        {refused ? <Notice tone="danger" className="lab-move-refusal">{refused}</Notice> : null}
      </>}
    </div>
  </Dialog>;
}
