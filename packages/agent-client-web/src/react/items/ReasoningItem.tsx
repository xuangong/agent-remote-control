import { TimelineTitle } from '../TimelineTitle.js';
import { useId } from 'react';
import { useTranslate } from '../locale.js';
import { ItemDetailNote, useItemDetail } from '../ItemDetail.js';
import { useItemDisclosure } from '../TimelineDisplay.js';
import { ContentPreview } from './ContentPreview.js';
import type { AgentTimelineItem, ProjectedTimelineEntry } from '@orchardworks/agent-remote-protocol';
import { MarkdownContent } from '../MarkdownContent.js';

export function ReasoningItem({ item, entry }: { readonly item: Extract<AgentTimelineItem, { type: 'reasoning' }>; readonly entry?: ProjectedTimelineEntry }) {
  const t = useTranslate();
  const { expanded, preview, toggle } = useItemDisclosure();
  const contentId = useId();
  const detailState = useItemDetail(entry, expanded);
  return <article className="agent-timeline-item agent-reasoning">
    <button
      type="button"
      className="agent-reasoning-toggle"
      aria-expanded={expanded}
      aria-controls={contentId}
      onClick={toggle}
    >
      <TimelineTitle disclose={toggle}>{t('timeline.reasoning')}</TimelineTitle><span aria-hidden="true">{expanded ? '−' : '+'}</span>
    </button>
    {preview && detailState === 'whole' ? <ContentPreview text={item.text} /> : null}
    <div id={contentId} className="agent-reasoning-details" hidden={!expanded}>{expanded ? detailState === 'whole' ? <MarkdownContent markdown={item.text} className="agent-reasoning-content" /> : <ItemDetailNote state={detailState} /> : null}</div>
  </article>;
}
