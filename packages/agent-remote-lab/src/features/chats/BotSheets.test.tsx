// @vitest-environment jsdom
import { act } from 'react';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { LocaleContext } from '@orchardworks/agent-client-web/react';
import { render } from '../../test/setup.js';
import { NewBotSheet } from './NewBotSheet.js';
import { RemoveBotSheet } from './RemoveBotSheet.js';
import { ViewOptions } from '../windows/ViewOptions.js';
import { BotWorkbenchSheets } from '../windows/BotWorkbenchSheets.js';

const dialogMethods = ['showModal', 'close'] as const;
const originalDialog = Object.fromEntries(dialogMethods.map(name => [name, Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, name)]));
beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.setAttribute('open', ''); } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute('open'); } });
});
afterAll(() => {
  for (const name of dialogMethods) {
    const original = originalDialog[name];
    if (original) Object.defineProperty(HTMLDialogElement.prototype, name, original);
    else delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>)[name];
  }
});
const zh = (node: JSX.Element) => <LocaleContext.Provider value="zh">{node}</LocaleContext.Provider>;

it('asks before removing an assistant, in English and in Chinese', async () => {
  const sheet = <RemoveBotSheet name="Helper" groupTitle="Research" window={undefined} viewId="v1" onCancel={() => {}} onRemove={() => {}} />;
  expect((await render(sheet)).textContent).toContain('Remove “Helper”?');
  const chinese = (await render(zh(sheet))).textContent!;
  expect(chinese).toContain('移除“Helper”？');
  expect(chinese).toContain('取消');
  expect(chinese).toContain('它的会话会继续运行。');
});

it('speaks Chinese in the New assistant sheet', async () => {
  const text = (await render(zh(<NewBotSheet open onClose={() => {}} groups={[]} onGroupChange={() => {}} hosts={[{ id: 'h', name: 'Lab' }]} hostId="h" onHostChange={() => {}} providers={[]} providerId="" nativeProviderId=""
    onProviderChange={() => {}} options={{}} onOptionsChange={() => {}} canBrowse={false} starting={false} onStart={() => {}} />))).textContent!;
  expect(text).toContain('没有可用的 provider');
  expect(text).toContain('开始');
});

it('renders no hard-coded English in the New assistant sheet in Chinese', async () => {
  const container = await render(zh(<NewBotSheet open onClose={() => {}} groups={[]} onGroupChange={() => {}} hosts={[{ id: 'h', name: 'Lab' }, { id: 'g', name: 'Mini' }]} hostId="h" onHostChange={() => {}}
    providers={[{ id: 'p', name: 'Claude' }]} providerId="p" nativeProviderId="" onProviderChange={() => {}} options={{}} onOptionsChange={() => {}} canBrowse={false} starting={false} onStart={() => {}} />));
  const names = /Lab|Mini|Claude/g;
  const words = [container.textContent ?? '', ...[...container.querySelectorAll('[aria-label],[title],[placeholder]')].flatMap(element => ['aria-label', 'title', 'placeholder'].map(name => element.getAttribute(name) ?? ''))]
    .flatMap(text => text.replace(names, ' ').match(/[A-Za-z][A-Za-z'-]+/g) ?? []);
  expect(words).toEqual([]);
});

it('speaks Chinese in the View options panel', async () => {
  const container = await render(zh(<ViewOptions triggerRef={{ current: null }} headerVisible sidebarVisible inspectorVisible={false} compact={false} inert={false}
    onSetAllVisible={() => {}} onToggleHeader={() => {}} onToggleSidebar={() => {}} onToggleInspector={() => {}} />));
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="视图选项"]')!.click());
  expect(container.textContent).toContain('面板');
  expect(container.textContent).toContain('全部隐藏');
});

const footer = () => [...document.querySelectorAll<HTMLButtonElement>('dialog.orchard-dialog footer button')].map(item => [item.textContent, item.getAttribute('data-variant')]);

it('asks in the unified dialog, with a plain Cancel first and the one action last in its own style', async () => {
  await render(<RemoveBotSheet name="Helper" groupTitle="Research" window={undefined} viewId="v1" onCancel={() => {}} onRemove={() => {}} />);
  expect(footer()).toEqual([['Cancel', 'plain'], ['Remove', 'destructive']]);
});

it('shows New assistant as a dialog whose Start is the one primary button and whose Host and Provider are labelled selects', async () => {
  await render(<NewBotSheet open onClose={() => {}} groups={[]} onGroupChange={() => {}} hosts={[{ id: 'h', name: 'Lab' }, { id: 'g', name: 'Mini' }]} hostId="h" onHostChange={() => {}}
    providers={[{ id: 'p', name: 'Claude' }]} providerId="p" nativeProviderId="" onProviderChange={() => {}} options={{}} onOptionsChange={() => {}} canBrowse={false} starting={false} onStart={() => {}} />);
  expect(footer()).toEqual([['Cancel', 'plain'], ['Start', 'primary']]);
  const dialog = document.querySelector('dialog.orchard-dialog')!;
  expect([...dialog.querySelectorAll('label')].map(label => label.textContent)).toEqual(['Host', 'Provider', 'Group']);
  for (const label of dialog.querySelectorAll<HTMLLabelElement>('label')) expect(document.getElementById(label.htmlFor)!.tagName).toBe('SELECT');
  expect(dialog.querySelector('footer [data-variant="primary"]')!.getAttribute('form')).toBe(dialog.querySelector('form')!.id);
});

const research = { id: 'research', name: 'Research' }, notes = { id: 'notes', name: 'Notes' };
const groupField = (node: JSX.Element) => async () => {
  await render(node);
  const label = [...document.querySelectorAll<HTMLLabelElement>('dialog.orchard-dialog label')].filter(item => item.textContent === 'Group').at(-1)!;
  const select = document.getElementById(label.htmlFor) as HTMLSelectElement;
  return { select, labels: [...select.options].map(option => [option.value, option.textContent]) };
};
const sheet = (props: Partial<Parameters<typeof NewBotSheet>[0]> = {}) => <NewBotSheet open onClose={() => {}} groups={[research, notes]} onGroupChange={() => {}} hosts={[{ id: 'h', name: 'Lab' }]} hostId="h" onHostChange={() => {}}
  providers={[{ id: 'p', name: 'Claude' }]} providerId="p" nativeProviderId="" onProviderChange={() => {}} options={{}} onOptionsChange={() => {}} canBrowse={false} starting={false} onStart={() => {}} {...props} />;

it('starts the group of a new assistant on Ungrouped, listing the groups people made before it', async () => {
  const { select, labels } = await groupField(sheet())();
  expect(labels).toEqual([['research', 'Research'], ['notes', 'Notes'], ['', 'Ungrouped']]);
  expect(select.value).toBe('');
});

it('starts the group on the group the sheet was opened from, and reports the group chosen', async () => {
  const chosen: Array<string | undefined> = [];
  const { select } = await groupField(sheet({ groupId: 'notes', onGroupChange: id => chosen.push(id) }))();
  expect(select.value).toBe('notes');
  await act(async () => { select.value = ''; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await act(async () => { select.value = 'research'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(chosen).toEqual([undefined, 'research']);
});

it('words the note by the field: it no longer says the assistant always starts in Ungrouped', async () => {
  const note = (await render(sheet())).querySelector('.lab-sheet-note')!.textContent!;
  expect(note).toBe('Starts a session there, in the group you choose. You can move it to another group at any time.');
  expect(note).not.toContain('joins Ungrouped');
  const chinese = (await render(zh(sheet()))).querySelector('.lab-sheet-note')!.textContent!;
  expect(chinese).toBe('会在那里开始一段会话，放进你选的分组。随时可以移到别的分组。');
});

it('asks before unbinding a workbench, and offers the bots to bind to in a dialog of their own', async () => {
  const props = { bots: [{ botId: 'b1', name: 'Chief' }], busy: false, onClose: () => {}, onFree: () => {}, onOpenBot: () => {}, onBind: () => {}, onUnbind: () => {} };
  await render(<BotWorkbenchSheets {...props} sheet="unbind" />);
  expect(footer()).toEqual([['Cancel', 'plain'], ['Unbind', 'destructive']]);
  await render(<BotWorkbenchSheets {...props} sheet="bind" />);
  expect([...document.querySelectorAll('dialog.orchard-dialog')].at(-1)!.querySelector('.lab-workbench-choices')!.textContent).toBe('Chief');
});
