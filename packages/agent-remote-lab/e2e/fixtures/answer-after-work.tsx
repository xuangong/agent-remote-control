import { createRoot } from 'react-dom/client';
import { createReplicaState } from '@orchardworks/agent-client';
import { TimelineRows } from '@orchardworks/agent-client/testing';
import { AgentTimeline, LocaleContext, ProcessModeContext, browserLocale } from '@orchardworks/agent-client-web/react';
import '@orchardworks/agent-client-web/theme.css';
import '@orchardworks/agent-client-web/styles.css';
import '@orchardworks/agent-client-web/primitives.css';

// A Claude Code bot's turn as the owner saw it: five tool calls, a long markdown answer, a remark about the release and a late command
// that ends the turn. The answer and the remark belong outside the work fold; the fold holds the six steps.
const other = (description: string) => ({ type: 'other', description }) as const;
const rows = new TimelineRows('claude');
rows.user('为啥你会挂一个5分钟的例行任务，叫work啊', { key: 'prompt', turnId: 'turn-1' });
rows.tool('ToolSearch', other('ToolSearch'), 'completed', { key: 'tool-search', turnId: 'turn-1' });
rows.tool('mcp__agent_remote__list_routines', other('mcp__agent_remote__list_routines'), 'completed', { key: 'list-routines', turnId: 'turn-1' });
rows.tool('Bash', { type: 'shell', command: 'python3 -c "r=[0.49,0.98,2.97]"' }, 'completed', { key: 'cost', turnId: 'turn-1' });
rows.tool('Bash', { type: 'shell', command: 'sed -n 1,20p packages/agent-relay-core/src/routines.ts' }, 'completed', { key: 'source', turnId: 'turn-1' });
rows.tool('mcp__agent_remote__update_board', other('mcp__agent_remote__update_board'), 'completed', { key: 'board', turnId: 'turn-1' });
rows.assistant('这个例行任务不是我挂的，是系统自动加的。我查了代码和这个 bot 的例行任务记录。\n\n**它是什么**\n- 名叫 `work`，由系统创建，专门用来“督促干活”。\n- 规则写在 `routines.ts`：只要账本上有没完成的事项，系统就给它挂上这个任务。\n\n**问题：这样太贵了**\n- 它已经运行了 27 次，大约是 **$27**。', { key: 'answer', turnId: 'turn-1' });
rows.assistant('The full gate passed. Releasing 0.3.23, detached so the 10-minute limit cannot cut it off:', { key: 'remark', turnId: 'turn-1' });
rows.tool('Bash', { type: 'shell', command: 'git push -q origin main' }, 'completed', { key: 'push', turnId: 'turn-1' });

const state = createReplicaState();
createRoot(document.getElementById('root')!).render(
  <main style={{ width: 560, maxWidth: '100%' }} aria-label="Conversation">
    <LocaleContext.Provider value={browserLocale()}>
      <ProcessModeContext.Provider value="concise">
        <AgentTimeline state={{ ...state, timeline: { ...state.timeline, epoch: 'answer-after-work', initialized: true, entries: rows.entries } }} />
      </ProcessModeContext.Provider>
    </LocaleContext.Provider>
  </main>,
);
