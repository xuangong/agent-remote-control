// The account's library, unattended work and audit as in-memory state for the Settings fixtures: the real sections run over a chain client that
// answers from this view and records what the person decides on `window.settingsActions`.
import type { BotChain, ChainAction, ChainView, Skill } from '@orchardworks/agent-remote-protocol';

const chief = 'b_' + '1'.repeat(32), tracker = 'b_' + '2'.repeat(32), worker = 'b_' + '3'.repeat(32);
const now = Date.parse('2026-11-30T09:00:00Z');
// ?cast=guide names the bots as the user guide does.
const guide = typeof location !== 'undefined' && new URLSearchParams(location.search).get('cast') === 'guide';
const cast = guide ? { [chief]: 'Atlas', [tracker]: 'Reviewer', [worker]: 'Windows Worker' } : { [chief]: 'Chief of staff', [tracker]: 'Release tracker', [worker]: 'Log reviewer' };
const chain = (id: string, extra: Partial<BotChain> = {}): BotChain => ({ id, cause: 'person', bot: chief, bots: [chief, tracker, worker], messages: 14, turns: 9, created: 2, subSessions: 3, depth: 4,
  usage: { tokens: 248_000 }, startedAt: now - 600_000, updatedAt: now - 60_000, ...extra });
const skills: Skill[] = [
  { name: 'release-notes', version: 3, description: 'Write release notes from the merged pull requests of the last week, grouped by area.', by: guide ? 'Reviewer' : 'Release tracker', at: 5, body: '1. List merged pull requests.\n2. Group them by area.', files: [],
    history: [{ version: 1, description: 'Write release notes.', body: 'List pull requests.', files: [], by: 'Release tracker', at: 1 }, { version: 2, description: 'Write release notes.', body: 'List and group.', files: [], at: 3 }] },
  { name: 'triage-failing-build', version: 1, description: 'Find the first failing step of a build and name its owner.', by: guide ? 'Windows Worker' : 'Log reviewer', at: 6, body: 'Read the log from the bottom.', files: [], history: [] },
];

// Five providers as the Hosts list them: Codex with a priced mini model, Claude Code with a saved choice, OpenCode with a saved choice its Host no longer lists,
// pi whose models have no price, and Copilot that has not listed its models yet.
export const backgroundModels: NonNullable<NonNullable<ChainView['unattended']>['backgroundModels']> = {
  codex: { label: 'Codex', listed: true, automatic: 'gpt-5.1-codex-mini', resolved: { model: 'gpt-5.1-codex-mini', source: 'automatic' },
    models: [{ value: 'gpt-5.1-codex', usd: 0.045 }, { value: 'gpt-5.1-codex-mini', usd: 0.009 }, { value: 'gpt-5.1-codex-max' }] },
  'claude-code': { label: 'Claude Code', listed: true, automatic: 'claude-haiku-4-5', resolved: { model: 'claude-haiku-4-5', source: 'account' },
    models: [{ value: 'claude-opus-4-1', usd: 0.375 }, { value: 'claude-sonnet-4-5', usd: 0.075 }, { value: 'claude-haiku-4-5', usd: 0.025 }] },
  opencode: { label: 'OpenCode', listed: true, automatic: 'opencode/small', resolved: { model: 'opencode/small', source: 'automatic', flags: ['account model not listed'] },
    models: [{ value: 'opencode/big', usd: 0.2 }, { value: 'opencode/small', usd: 0.012 }] },
  pi: { label: 'pi', listed: true, flag: 'no priced model', resolved: { source: 'fallback', flags: ['no priced model'] }, models: [{ value: 'pi-large' }, { value: 'pi-fast' }] },
  copilot: { label: 'Copilot', listed: false, flag: 'no model list', resolved: { source: 'fallback', flags: ['no model list'] }, models: [] },
};

export function settingsChainView(): ChainView {
  return {
    chains: [chain('c_0000000000000001', { passed: ['tokens'], approvals: [{ cwd: '/Users/someone/projects/agent-remote-control', at: now - 300_000, applied: 3 }] }),
      chain('c_0000000000000002', { cause: 'routine', bot: tracker, bots: [tracker], messages: 1, turns: 1, created: 0, subSessions: 0, depth: 0, usage: { tokens: 3_100 } })],
    paused: [], thresholds: { tokens: 200_000 }, names: cast,
    library: { about: [{ id: 'f00000001', text: 'Prefers short answers.', by: guide ? 'Atlas' : 'Chief of staff', at: 1 }, { id: 'f00000002', text: guide ? 'Name: Sam. Works on the shop-web repository, mostly in the mornings.' : 'Name: Xian. Replies in Chinese unless asked otherwise.', at: 2 }], skills, timeZone: 'Asia/Shanghai' },
    unattended: { settings: { budget: { perDay: 5, perMonth: 60 }, timeZone: 'Asia/Shanghai', absenceDays: 14, backgroundModels: { 'claude-code': 'claude-haiku-4-5', opencode: 'opencode/retired' }, prices: {
      'claude-haiku-4-5': { input: 1, cacheWrite: 1.25, cacheRead: 0.1, output: 5 }, 'claude-sonnet-4-5': { input: 3, cacheWrite: 3.75, cacheRead: 0.3, output: 15 } } },
    timeZone: 'Asia/Shanghai', day: '2026-11-30',
    today: { usd: 5.4, bots: { [chief]: { usd: 5.4, tokens: 1_840_000, turns: 12, runs: 1 } } }, month: { usd: 22.15, bots: { [chief]: { usd: 20.15, tokens: 9_100_000, turns: 80, runs: 44 }, [tracker]: { usd: 2, tokens: 800_000, turns: 9, runs: 8 } } },
    limits: [{ provider: 'mac/claude', resetsAt: now + 3 * 3_600_000 }], tripped: [{ scope: 'account', period: 'day' }], unpriced: ['my-local-model'], backgroundModels },
  };
}

/** A chain client over the view; what the person does is recorded and the view stays as it is. */
export function settingsChainClient(view: ChainView = settingsChainView()) {
  const actions: ChainAction[] = (window as unknown as { settingsActions: ChainAction[] }).settingsActions = [];
  return { list: async () => view, act: async (action: ChainAction) => { actions.push(action); } };
}
