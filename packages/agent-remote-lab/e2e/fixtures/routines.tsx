// A bot's routines in its details, and Settings > Unattended work (routines design 10): the real components over in-memory state. Five routines
// of a standing bot: a weekday check that costs a little, a paused one, one the Relay keeps for open work, one held by the budget, and one
// that skipped a run. What the person does is recorded on `window.routineActions` and changes what is shown next. `?settings` shows the settings page; `?panel=<px>` narrows the routines to a details column.
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { MISSING_MAIN_REPORT, dayKey, type ChainAction, type ChainView, type Routine } from '@orchardworks/agent-remote-protocol';
import { noPricedWords } from '@orchardworks/agent-client';
import { LocaleProvider, useTranslate } from '@orchardworks/agent-client-web/react';
import { bindLanguage } from '@orchardworks/agent-client-web/browser';
import { DetailsSection } from '../../src/conversation/assistant/details-kit.js';
import { BotPauseRow } from '../../src/conversation/assistant/BotPauseRow.js';
import { RoutinesList, type RoutinesChoice } from '../../src/conversation/assistant/RoutinesList.js';
import { backgroundModels } from './settings-chain-view.js';
import { SettingsLayout } from '../../src/ui/SettingsRow.js';
import { UnattendedSettings } from '../../src/features/settings/UnattendedSettings.js';
import '../../src/session-view-styles';
import '../../src/features/settings/settings.css';
import '../../src/conversation/assistant/assistant.css';
import './orchard-primitives.css';

const now = Date.now(), chief = 'b_' + '1'.repeat(32);
const base = { anchor: now - 86_400_000, runCount: 0 } as const;
let routines: Routine[] = [
  { ...base, id: 'r1', name: 'Morning check', by: 'bot', schedule: { kind: 'weekdays', days: [1, 2, 3, 4, 5], time: '08:30' }, model: 'claude-haiku-4-5', dueAt: now + 5 * 3_600_000, runCount: 2,
    runs: [{ n: 1, trigger: 'schedule', dueAt: now - 86_400_000, state: 'done', usd: 0.0214, tokens: 48_000, followOn: { turns: 0, tokens: 0, usd: 0 } }, { n: 2, trigger: 'schedule', dueAt: now - 600_000, state: 'running', missed: 2 }] },
  { ...base, id: 'r2', name: 'Weekly summary', by: 'person', schedule: { kind: 'weekdays', days: [5], time: '17:00' }, paused: true, runs: [] },
  { ...base, id: 'r3', name: 'work', by: 'system', work: true, schedule: { kind: 'quiet', minutes: 40 }, dueAt: now + 1_200_000, runCount: 4, beat: { watch: '0'.repeat(16), step: 3 },
    usage: [{ day: dayKey(now, 'Asia/Shanghai'), usd: 0.0187, tokens: 41_000, runs: 2 }],
    runs: [{ n: 1, trigger: 'schedule', dueAt: now - 7_200_000, state: 'skipped', outcome: 'skipped', reason: 'no signal' },
      { n: 2, trigger: 'schedule', dueAt: now - 5_400_000, state: 'done', outcome: 'triage', usd: 0.0021, tokens: 21_000, model: 'claude-haiku-4-5', followOn: { turns: 0, tokens: 0, usd: 0 }, modelSource: 'automatic' },
      { n: 3, trigger: 'schedule', dueAt: now - 3_600_000, state: 'done', outcome: 'woke', usd: 0.0166, tokens: 20_000, model: 'claude-haiku-4-5', followOn: { turns: 0, tokens: 0, usd: 0 }, modelSource: 'account', flags: ['bot model not listed'] },
      { n: 4, trigger: 'schedule', dueAt: now - 1_200_000, state: 'skipped', outcome: 'skipped', reason: 'no signal' }] },
  { ...base, id: 'r4', name: 'Look at the failing build and tell me what changed since yesterday, in one paragraph', by: 'person', schedule: { kind: 'every', minutes: 180 }, dueAt: now + 3_600_000, runCount: 1,
    runs: [{ n: 1, trigger: 'schedule', dueAt: now - 3_600_000, state: 'skipped', reason: 'budget' }] },
  { ...base, id: 'r6', name: 'Deploy failed', by: 'person', schedule: { kind: 'event' }, hook: { id: 'a'.repeat(12), hash: 'b'.repeat(64) }, events: ['{"service":"api"}', '{"service":"web"}'], runs: [], runCount: 0 },
  { ...base, id: 'r5', name: 'Quarter check', by: 'person', schedule: { kind: 'once', at: now + 86_400_000 * 20 }, dueAt: now + 86_400_000 * 20, runs: [] },
];
if (new URLSearchParams(location.search).has('empty')) routines = [];
if (new URLSearchParams(location.search).has('missing')) routines = [{
  ...base, id: 'inspection', name: 'Inspection', by: 'person', schedule: { kind: 'every', minutes: 15 }, runCount: 2,
  runs: [
    { n: 1, trigger: 'schedule', dueAt: now - 10_800_000, state: 'running', reason: MISSING_MAIN_REPORT, chain: 'c_0123456789abcdef' },
    { n: 2, trigger: 'schedule', dueAt: now - 60_000, state: 'skipped', reason: 'overlap' },
  ],
}];
const actions: unknown[] = (window as unknown as { routineActions: unknown[] }).routineActions = [];
const view = (): ChainView => ({ chains: [], paused: [], thresholds: {}, names: { [chief]: 'Chief of staff' }, unattended: { settings: { budget: { perDay: 5, perMonth: 60 }, timeZone: 'Asia/Shanghai', backgroundModels: { 'claude-code': 'claude-haiku-4-5', opencode: 'opencode/retired' }, prices: { 'claude-haiku-4-5': { input: 1, cacheWrite: 1.25, cacheRead: 0.1, output: 5 }, 'gpt-5.1-codex-mini': { input: 0.25, cacheWrite: 0, cacheRead: 0.03, output: 2 } } }, timeZone: 'Asia/Shanghai', day: '2026-11-30',
  today: { usd: 5.4, bots: { [chief]: { usd: 5.4, tokens: 1_840_000, turns: 12, runs: 7 } } }, month: { usd: 22.15, bots: { [chief]: { usd: 22.15, tokens: 9_100_000, turns: 80, runs: 44 } } },
  limits: [{ provider: 'mac/claude', resetsAt: now + 3 * 3_600_000 }], tripped: [{ scope: 'account', period: 'day' }], unpriced: ['my-local-model'], backgroundModels } });
const client = { list: async () => view(), act: async (action: ChainAction) => { actions.push(action); } };

function Details() {
  const t = useTranslate();
  const [, bump] = useState(0);
  const change = async (record: unknown, apply: () => void) => { actions.push(record); apply(); bump(count => count + 1); };
  const choice: RoutinesChoice = { routines, zone: 'Asia/Shanghai', hold: 'budget', botPaused: false, ...(new URLSearchParams(location.search).has('warning') ? { backgroundWarning: noPricedWords('pi', undefined, t) } : {}), models: [{ value: 'default', label: 'Default' }, { value: 'sonnet', label: 'Sonnet' }, { value: 'haiku', label: 'Haiku' }],
    hookUrl: token => `https://relay.example/hooks/ns/${token}`, rotateHook: name => change({ rotate: name }, () => undefined).then(() => ({ token: 'abc123abc123.' + 'x'.repeat(43) })),
    pauseBot: paused => change({ pauseBot: paused }, () => undefined),
    save: spec => change({ save: spec }, () => { routines = [...routines.filter(item => item.name !== spec.name), { ...base, id: spec.name, name: spec.name, by: 'person', schedule: spec.schedule, runs: [], ...(spec.workspace ? { workspace: spec.workspace } : {}), ...(spec.prompt ? { prompt: spec.prompt } : {}) }]; }).then(() => spec.schedule.kind === 'event' ? { token: 'abc123abc123.' + 'y'.repeat(43) } : undefined),
    pause: (name, paused) => change({ pause: [name, paused] }, () => { routines = routines.map(item => item.name === name ? (paused ? { ...item, paused: true as const } : (({ paused: _p, ...rest }) => rest)(item)) : item); }),
    remove: name => change({ remove: name }, () => { routines = routines.filter(item => item.name !== name); }),
    test: name => change({ test: name }, () => { routines = routines.map(item => item.name === name ? { ...item, runs: [...item.runs, { n: item.runCount + 1, trigger: 'test' as const, dueAt: Date.now(), state: 'waiting' as const }] } : item); }) };
  return <main className="lab-settings lab-assistant-details-body" aria-label="Routines" style={{ padding: 16, maxWidth: 560, width: Number(new URLSearchParams(location.search).get('panel')) || undefined }}><div className="lab-details-panel"><DetailsSection title="Unattended work"><BotPauseRow routines={choice} /></DetailsSection></div><RoutinesList choice={choice} /></main>;
}
createRoot(document.getElementById('root')!).render(<LocaleProvider language={bindLanguage(document, localStorage, window)}>
  {new URLSearchParams(location.search).has('settings') ? <main className="lab-settings" aria-label="Unattended work" style={{ padding: 16, maxWidth: 720 }}><SettingsLayout><UnattendedSettings baseUrl="/" client={client} /></SettingsLayout></main> : <Details />}
</LocaleProvider>);
