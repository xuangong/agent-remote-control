import { useContext, useEffect, useRef, useState } from 'react';
import { MOVE_REFUSALS, type MoveReadiness, type MoveReadinessCheck, type MoveRefusal, type MoveStatus, type MoveTarget } from '@orchardworks/agent-remote-protocol';
import { MoveRefused } from '@orchardworks/agent-client';
import { Dialog, Field, Notice, Select, TextInput } from '@orchardworks/agent-client-web/primitives';
import { LocaleContext, useTranslate, type MoveHost } from '@orchardworks/agent-client-web/react';
import { Button } from '../../ui/Button.js';
import { dateLocale, replyTime } from '../../kernel/reply-time.js';
import { DetailsBody } from './details-kit.js';
import { moveChecks } from './move-checks.js';

/** What the details need to move a standing bot (`bot-migration.md`, M18, M19 and M24). */
export interface MoveChoice {
  readonly name: string;
  /** What the bot is doing now, as its presence says. */
  readonly activity: 'idle' | 'working' | 'needs_you';
  readonly hosts: readonly MoveHost[];
  status(): Promise<MoveStatus>;
  start(target: MoveTarget): Promise<MoveStatus>;
  /** Whether the target folder is ready: the target computer's answer about it, read-only. */
  check(target: MoveTarget): Promise<MoveReadiness>;
}
/** How often an open dialog reads a move under way again. */
export const MOVE_POLL_MS = 3000;
/** How long the target must stay unchanged before its folder is checked, so typing a path asks once. */
export const MOVE_CHECK_DELAY_MS = 400;
/** The folder checks the dialog lists; the agent is one of the page's own checks. */
const FOLDER_CHECKS = new Set<MoveReadinessCheck['key']>(['folder', 'repository', 'same_repository', 'branch', 'clean']);
const MARKS: Record<MoveReadinessCheck['state'], { ok: string; mark: string }> = { pass: { ok: 'true', mark: '✓' }, fail: { ok: 'false', mark: '✕' }, warn: { ok: 'warn', mark: '!' },
  pending: { ok: 'pending', mark: '…' }, skipped: { ok: 'skipped', mark: '–' } };
type Translate = ReturnType<typeof useTranslate>;
/** A folder check in the reader's language: what it checks when it passed or was skipped, else why it did not pass. */
function readinessWords(check: MoveReadinessCheck, words: { host: string; name: string }, t: Translate): string {
  const values = { ...words, branch: check.branch ?? '', count: check.changes ?? 0 };
  return check.code && check.state !== 'pass' && check.state !== 'skipped' ? t(`move.ready.code.${check.code}`, values) : t(`move.ready.${check.key as 'folder'}`, values);
}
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

function phaseWords(status: MoveStatus, name: string, hostName: (id: string) => string, time: (at: number) => string, t: Translate): string {
  const move = status.move!;
  if (move.phase === 'failed' && move.failure === 'target_not_ready' && move.readiness) {
    const words = { host: hostName(move.target.hostId), name };
    return t('move.phase.failed', { reason: move.readiness.checks.filter(check => check.state === 'fail').map(check => readinessWords(check, words, t)).join(' ') });
  }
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
  const [readiness, setReadiness] = useState<MoveReadiness | 'checking' | 'unavailable'>();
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
  // The target folder is checked on the target computer a moment after the target stops changing; an older answer is dropped.
  const folder = cwd.trim(), online = !!host?.online;
  useEffect(() => {
    if (started || !folder || !online) { setReadiness(undefined); return; }
    let current = true;
    setReadiness('checking');
    const timer = setTimeout(() => { move.check({ hostId, providerId: chosenProvider, cwd: folder }).then(next => { if (current) setReadiness(next); }, () => { if (current) setReadiness('unavailable'); }); }, MOVE_CHECK_DELAY_MS);
    return () => { current = false; clearTimeout(timer); };
  }, [move, hostId, chosenProvider, folder, online, started]);
  const answered = typeof readiness === 'object' ? readiness : undefined;
  const checked = status ? moveChecks({ now: Date.now(), status, host, providerId: chosenProvider, activity: move.activity, ...(answered ? { readiness: answered } : {}) }) : undefined;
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
    <Button variant="primary" disabled={pending || !checked || !!checked.refusal || !cwd.trim() || !answered} aria-busy={pending || undefined} data-move-confirm="" onClick={() => void submit()}>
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
        {readiness ? <section className="lab-move-ready" aria-label={t('move.ready')}>
          <h3>{t('move.ready')}</h3>
          {readiness === 'checking' ? <p role="status" className="lab-move-ready-status">{t('move.ready.checking', { host: host?.name ?? hostId })}</p> : null}
          {readiness === 'unavailable' ? <p role="status" className="lab-move-ready-status">{t('move.ready.unavailable')}</p> : null}
          {answered ? <ul>
            {answered.checks.filter(check => FOLDER_CHECKS.has(check.key)).map(check => <li key={check.key} data-ok={MARKS[check.state].ok} data-code={check.code}>
              <span className="lab-move-check-mark" aria-hidden="true">{MARKS[check.state].mark}</span>{readinessWords(check, { host: host?.name ?? hostId, name: move.name }, t)}</li>)}
          </ul> : null}
        </section> : null}
        {checked?.refusal && !refused ? <Notice tone="warning" className="lab-move-refusal">{t(`move.refusal.${checked.refusal}`)}</Notice> : null}
        {refused ? <Notice tone="danger" className="lab-move-refusal">{refused}</Notice> : null}
      </>}
    </div>
  </Dialog>;
}
