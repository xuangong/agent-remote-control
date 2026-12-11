import { createRoot } from 'react-dom/client';
import { createReplicaState } from '@orchardworks/agent-client';
import { TimelineRows } from '@orchardworks/agent-client/testing';
import { AgentTimeline, LocaleContext, ProcessModeContext, browserLocale } from '@orchardworks/agent-client-web/react';
import '@orchardworks/agent-client-web/theme.css';
import '@orchardworks/agent-client-web/styles.css';
import '@orchardworks/agent-client-web/primitives.css';

// A coordinator's turn as the owner saw it on an iPhone in content only: it speaks, reads its board, speaks again, starts a
// sub-session and reports. Every one of its three messages belongs outside the work line; the line holds the two tool calls.
const other = (description: string) => ({ type: 'other', description }) as const;
const rows = new TimelineRows('claude');
rows.user('一次summary cost $250？这个肯定不对', { key: 'prompt', turnId: 'turn-1' });
rows.assistant('对，这个数字很可疑。我先查是不是记账算错了。', { key: 'remark-1', turnId: 'turn-1' });
rows.tool('mcp__agent_remote__board', other('mcp__agent_remote__board'), 'completed', { key: 'board', turnId: 'turn-1' });
rows.assistant('第 2 次运行在 0.3.47 发布之前，正好是第 45 项修过的记账错误。', { key: 'remark-2', turnId: 'turn-1' });
rows.tool('mcp__agent_remote__create_sub_session', other('mcp__agent_remote__create_sub_session'), 'completed', { key: 'sub-session', turnId: 'turn-1' });
rows.assistant('You\'re right, that number is off. Here\'s my first read:\n\n- **Run 2 (the $250 one)** was before 0.3.47 shipped.\n- **But two runs after 0.3.47 still look high.**\n\nI\'ve opened a sub-session to check these runs one by one.', { key: 'answer', turnId: 'turn-1' });

const state = createReplicaState();
createRoot(document.getElementById('root')!).render(
  <main style={{ width: 560, maxWidth: '100%' }} aria-label="Conversation">
    <LocaleContext.Provider value={browserLocale()}>
      <ProcessModeContext.Provider value="concise">
        <AgentTimeline state={{ ...state, timeline: { ...state.timeline, epoch: 'content-only', initialized: true, entries: rows.entries } }} />
      </ProcessModeContext.Provider>
    </LocaleContext.Provider>
  </main>,
);
