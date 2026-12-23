import { errorWords } from '@orchardworks/agent-client';
import { ResourceDownload } from '../ResourceDownload.js';
import { Fragment, useContext, useState } from 'react';
import { FilePreviewContext } from '../FilePreviewContext.js';
import { ImagePreview } from '../ImagePreview.js';
import { loadLocalResource } from '../local-resource.js';
import { TimelineTitle } from '../TimelineTitle.js';
import { useTranslate } from '../locale.js';
import { parseTaskInputs, splitCutReply, splitSessionReferences, type AgentTimelineItem } from '@orchardworks/agent-remote-protocol';
import { TaskInputItem } from './TaskInputItem.js';
import { MarkdownContent } from '../MarkdownContent.js';
import { CommunicationContent } from '../CommunicationContent.js';
import { blankAssistantMessage, type MessageGroupPosition } from '../timeline-render-model.js';
import type { MarkdownResourceContext } from '../markdown-resources.js';
import { SessionExcerptList, SessionReferenceNoteView, withoutSessionExcerpts, withoutSessionReferences } from '../SessionExcerpts.js';
import { Bubble } from '../../primitives/Bubble.js';
import { BubbleAvatar, BubbleTime } from '../bubble-foot.js';

type Message = Extract<AgentTimelineItem, { type: 'user_message' | 'assistant_message' }>;

interface MessageItemProps<T extends Message> {
  readonly item: T;
  readonly messageGroup?: MessageGroupPosition;
  readonly resourceContext?: MarkdownResourceContext;
  /** An answer's last bubble carries the assistant's avatar at its foot, still in earlier turns; the bubbles before it keep its room. */
  readonly foot?: 'avatar' | 'still' | 'space';
}

export function UserMessageItem({ item, messageGroup, resourceContext }: MessageItemProps<Extract<Message, { type: 'user_message' }>>) {
  // A task's brief or result reached this session as input; it reads as a card, not as something the person wrote.
  const tasks = item.content?.some(part => part.type !== 'text') ? undefined : parseTaskInputs(splitCutReply(splitSessionReferences(item.text).text).text);
  if (tasks) return <TaskInputItem inputs={tasks} resourceContext={resourceContext} />;
  return <MessageBubble item={item} messageGroup={messageGroup} resourceContext={resourceContext} />;
}

export function AssistantMessageItem({ item, messageGroup, resourceContext, foot }: MessageItemProps<Extract<Message, { type: 'assistant_message' }>>) {
  if (blankAssistantMessage(item)) return null;
  return <MessageBubble item={item} messageGroup={messageGroup} resourceContext={resourceContext} foot={foot} />;
}

export function MessageItem({ item }: { readonly item: Message }) {
  return item.type === 'user_message'
    ? <UserMessageItem item={item} />
    : <AssistantMessageItem item={item} />;
}

function MessageBubble({ item: message, messageGroup = 'single', resourceContext, foot }: MessageItemProps<Message>) {
  const t = useTranslate();
  const user = message.type === 'user_message';
  // Quoted excerpts travel at the end of the user's text; they read as attachments of the message.
  // A reference note travels before them and reads as the message's references.
  const quoted = message.type === 'user_message' ? withoutSessionExcerpts(message) : { item: message, excerpts: [] };
  const { item, note } = quoted.item.type === 'user_message' ? withoutSessionReferences(quoted.item) : { item: quoted.item, note: undefined };
  const excerpts = quoted.excerpts;
  const withdrawn = item.type === 'user_message' && item.withdrawn !== undefined;
  // A message is a bubble: the person's on the right, the assistant's on the left. Only a background check keeps a kicker, since it was
  // not the person who wrote it.
  const article = <article
    className={`agent-timeline-item agent-message agent-message-${user ? 'user' : 'assistant'} agent-message-group-${messageGroup}${withdrawn ? ' agent-message-withdrawn' : ''}`}
    aria-label={t(withdrawn ? 'timeline.message.notSent' : user ? 'timeline.message.user' : 'timeline.message.assistant')}
    data-message-group={messageGroup}
  >
    {user && item.background ? <header className="agent-item-header">
      <TimelineTitle className="agent-item-kicker">{t('timeline.message.backgroundCheck')}</TimelineTitle>
    </header> : null}
    {item.type === 'user_message' && item.content?.some(part => part.type !== 'text')
      ? <div className="agent-message-ordered-content">{item.content.map((part, index) => part.type === 'text'
        ? <Fragment key={index}><span className="agent-message-part-space">{part.text.match(/^\s*/)?.[0]}</span>{part.text.trim() ? <MarkdownContent markdown={part.text} className="agent-message-text-part" resourceContext={resourceContext} /> : null}<span className="agent-message-part-space">{part.text.trim() ? part.text.match(/\s*$/)?.[0] : null}</span></Fragment>
        : part.type === 'resource' ? <ResourceDownload key={index} resourceId={part.locator.replace(/^input-resource:/, '')} label={part.label} name={part.name} byteLength={part.byteLength} sha256={part.sha256} />
        : <MessageImageTag key={index} label={part.label} locator={part.locator} context={resourceContext} />)}</div>
      : item.text || !excerpts.length && !note ? <MarkdownContent markdown={item.text} resourceContext={resourceContext} /> : null}
    <SessionReferenceNoteView note={note} />
    <SessionExcerptList excerpts={excerpts} />
  </article>;
  return <>
    <Bubble from={user ? 'mine' : 'theirs'} className="agent-bubble" avatar={user ? undefined : foot === 'avatar' || foot === 'still' ? <BubbleAvatar still={foot === 'still'} /> : foot === 'space' ? <span className="agent-bubble-avatar-space" /> : undefined}>{article}</Bubble>
    <BubbleTime side={user ? 'mine' : 'theirs'} />
    {withdrawn ? <WithdrawnNote text={item.text} /> : null}
  </>;
}

function MessageImageTag({ label, locator, context }: { label: string; locator: string; context?: MarkdownResourceContext }) {
  const t = useTranslate();
  const preview = useContext(FilePreviewContext);
  const [blob, setBlob] = useState<Blob>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  async function open(): Promise<void> {
    if (!context) return;
    if (preview) { preview.open({ locator, context, returnFocus: document.activeElement instanceof HTMLElement ? document.activeElement : undefined }); return; }
    setLoading(true); setError(undefined);
    try {
      const { detail } = await loadLocalResource(context, locator);
      if (!detail || detail.status !== 'available' || !('contentBase64' in detail) || !detail.mediaType?.startsWith('image/')) throw new Error(t('timeline.message.imageUnavailable'));
      setBlob(new Blob([Uint8Array.from(atob(detail.contentBase64), value => value.charCodeAt(0))], { type: detail.mediaType }));
    } catch (reason) { setError(errorWords(reason, t, 'timeline.message.imageUnavailable')); }
    finally { setLoading(false); }
  }
  return <><button type="button" className="agent-image-tag" aria-label={t('timeline.message.preview', { label })} aria-busy={loading} disabled={!context || loading}
    title={error ?? t('timeline.message.preview', { label })} onClick={() => void open()}>[{label}]</button>
    {error ? <span role="alert">{error}</span> : null}
    {blob ? <ImagePreview blob={blob} label={label} onClose={() => setBlob(undefined)} /> : null}</>;
}

/** Received agent messages are conversation content, never editable user prompts. */
export function AgentCommunicationItem({ item, resourceContext }: {
  item: Extract<AgentTimelineItem, { type: 'agent_communication' }>;
  resourceContext?: MarkdownResourceContext;
}) {
  const t = useTranslate();
  return <article className="agent-timeline-item agent-message agent-message-assistant agent-message-group-single" aria-label={t('timeline.message.agent')}>
    <CommunicationContent item={item} resourceContext={resourceContext} />
  </article>;
}

/** Input removed from the native queue when the work was stopped; it never reached the agent. */
function WithdrawnNote({ text }: { readonly text: string }) {
  const t = useTranslate();
  const [copied, setCopied] = useState(false);
  return <p className="agent-message-withdrawn-note" role="note">
    <span>{t('timeline.message.withdrawn')}</span>
    {text.trim() && typeof navigator !== 'undefined' && navigator.clipboard
      ? <button type="button" className="agent-message-withdrawn-copy" onClick={() => { void navigator.clipboard.writeText(text).then(() => setCopied(true), () => {}); }}>
        {t(copied ? 'common.copied' : 'timeline.message.copyText')}
      </button> : null}
  </p>;
}
