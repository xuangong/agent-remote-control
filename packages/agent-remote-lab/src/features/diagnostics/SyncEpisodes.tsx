import type { SyncTraceEpisode } from '@orchardworks/agent-client';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { useSyncEpisodes } from '../../kernel/device-sync-trace.js';

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** The "Syncing…" episodes of one conversation on this device, newest first: when each began, how long it lasted, and its stages in order. */
export function SyncEpisodes({ agentId }: { agentId?: string }) {
  const t = useTranslate();
  const episodes: readonly SyncTraceEpisode[] = useSyncEpisodes(agentId);
  return <section className="lab-inspector-group lab-sync-episodes" data-testid="sync-episodes" aria-label={t('diagnostics.sync.title')}>
    <h3>{t('diagnostics.sync.title')}</h3>
    {episodes.length ? <ol>
      {episodes.map(episode => <li key={episode.startedAt} data-open={episode.endedAt === undefined ? 'true' : undefined}>
        <time dateTime={new Date(episode.startedAt).toISOString()}>{clock(episode.startedAt)}</time>{' · '}
        {episode.endedAt === undefined ? t('diagnostics.sync.open') : seconds(episode.endedAt - episode.startedAt)}{' · '}
        {episode.steps.map((step, index) => <span key={step.at} data-stage={step.stage}>{index ? ' → ' : ''}{t(`diagnostics.sync.stage.${step.stage}`)}{step.ms !== undefined ? ` ${seconds(step.ms)}` : ''}</span>)}
      </li>)}
    </ol> : <p>{t('diagnostics.sync.none')}</p>}
  </section>;
}
