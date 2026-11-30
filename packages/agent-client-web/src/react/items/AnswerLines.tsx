import { AssistantAvatar } from '../../primitives/AssistantAvatar.js';
import { Bubble } from '../../primitives/Bubble.js';
import { useTranslate } from '../locale.js';
import { MarkdownContent } from '../MarkdownContent.js';
import type { AskLine } from '../TaskDirectory.js';

/**
 * What the person asked a bot from this conversation, and its answer. An answer is a message like any other: a bubble with the bot's avatar
 * and, above its text, who answered and the question it answers, quoted. An ask still being answered is one quiet line that opens to the
 * question. The question never reached this conversation's session, so these are the only trace of it here.
 */
export function AnswerLines({ lines }: { readonly lines: readonly AskLine[] }) {
  const t = useTranslate();
  if (!lines.length) return null;
  return <div className="agent-timeline-item agent-answer-lines" data-answer-lines="">
    {lines.map(line => line.answer
      ? <article key={line.id} className="agent-answer" data-ask-id={line.id} data-answered="" aria-label={t('timeline.botAnswered', { bot: line.bot })}>
        <Bubble from="theirs" avatar={<AssistantAvatar id={line.avatarId ?? line.botId} {...(line.picture ? { picture: line.picture } : {})} size={26} />} className="agent-answer-bubble">
          <p className="agent-answer-head">{t('timeline.botAnswered', { bot: line.bot })}</p>
          <blockquote className="agent-ask-quote"><strong>{t('timeline.botAsked')}</strong> {line.text}</blockquote>
          <MarkdownContent markdown={line.answer.text} />
        </Bubble>
      </article>
      : <details key={line.id} className="agent-assistant-messages" data-ask-id={line.id}>
        <summary>{t('timeline.botAnswering', { bot: line.bot })}</summary>
        <p className="agent-ask-question"><strong>{t('timeline.botAsked')}</strong> {line.text}</p>
      </details>)}
  </div>;
}
