// Settings > About you and Settings > Skills (shared-memory-and-skills design): the real components over in-memory state. What the person does is
// recorded on `window.libraryActions` and changes what is shown next. `?zh` is not needed: the language follows the page.
import { createRoot } from 'react-dom/client';
import type { AboutFact, ChainAction, ChainView, Skill } from '@orchardworks/agent-remote-protocol';
import { LocaleProvider } from '@orchardworks/agent-client-web/react';
import { bindLanguage } from '@orchardworks/agent-client-web/browser';
import { SettingsLayout } from '../../src/ui/SettingsRow.js';
import { StyleSettings } from '../../src/features/settings/StyleSettings.js';
import { AboutSettings } from '../../src/features/settings/AboutSettings.js';
import { SkillsSettings } from '../../src/features/settings/SkillsSettings.js';
import '../../src/session-view-styles';
import '../../src/features/settings/settings.css';
import '../../src/conversation/assistant/assistant.css';
import './orchard-primitives.css';

let style = 'Answer briefly, in Chinese. No pleasantries.';
let about: AboutFact[] = [
  { id: 'f00000001', text: 'Prefers short answers.', by: 'Chief of staff', at: 1 },
  { id: 'f00000002', text: 'Name: Xian. Replies in Chinese unless asked otherwise, and wants every date written as year-month-day.', at: 2 },
];
let skills: Skill[] = [
  { name: 'release-notes', version: 3, description: 'Write release notes from the merged pull requests of the last week, grouped by area, in the voice of the changelog.', by: 'Release tracker', at: 5,
    body: '1. List merged pull requests.\n2. Group them by area.\n3. Write one line each.', files: [{ path: 'refs/template.md', content: '# Notes' }],
    history: [{ version: 1, description: 'Write release notes.', body: 'List pull requests.', files: [], by: 'Release tracker', at: 1 }, { version: 2, description: 'Write release notes.', body: 'List and group.', files: [], at: 3 }] },
  { name: 'triage-failing-build', version: 1, description: 'Find the first failing step of a build and name its owner.', by: 'Log reviewer', at: 6, body: 'Read the log from the bottom.', files: [], history: [] },
];
const actions: unknown[] = (window as unknown as { libraryActions: unknown[] }).libraryActions = [];
const view = (): ChainView => ({ chains: [], paused: [], thresholds: {}, names: {}, library: { ...(style ? { style } : {}), about, skills, timeZone: 'Asia/Shanghai' } });
const client = { list: async () => view(), act: async (action: ChainAction) => {
  actions.push(action);
  if (action.action === 'style_set') style = action.style ?? '';
  if (action.action === 'about_set') about = action.about.map((fact, index) => ({ ...(about.find(item => item.id === fact.id) ?? { at: 9 }), id: fact.id ?? `f0000010${index}`, text: fact.text }));
  if (action.action === 'skill_delete') skills = skills.filter(skill => skill.name !== action.name);
  if (action.action === 'skill_save') skills = skills.map(skill => skill.name === action.name ? { ...skill, description: action.description, body: action.body, version: skill.version + 1 } : skill);
} };
createRoot(document.getElementById('root')!).render(<LocaleProvider language={bindLanguage(document, localStorage, window)}>
  <main className="lab-settings" aria-label="Library" style={{ padding: 16, maxWidth: 720 }}>
    <SettingsLayout><StyleSettings baseUrl="/" client={client} /><AboutSettings baseUrl="/" client={client} /><SkillsSettings baseUrl="/" client={client} /></SettingsLayout>
  </main>
</LocaleProvider>);
