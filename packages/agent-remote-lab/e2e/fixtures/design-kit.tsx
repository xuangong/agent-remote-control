// The design kit of the Orchard UI on one page, in both themes and both languages: every shared component in its states, and the
// widths at which its rules apply (a card, a row and a table at 240, 320, 390 and 600 px). No client, Relay or Controller.
// ?theme=light|dark|system sets the appearance; the words follow the browser's language (en, zh).
import { useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { LocaleProvider } from '@orchardworks/agent-client-web/react';
import { bindAppearance, bindLanguage } from '@orchardworks/agent-client-web/browser';
import {
  ActivityGroup, Badge, Button, CopyField, DataTable, Dialog, Disclosure, EmptyState, Field, MoneyInput, Notice, NumberInput, PinnedBanner, SaveBar,
  SegmentedControl, Section, Select, Skeleton, Stat, StatStrip, TextArea, TextInput, Toggle,
} from '@orchardworks/agent-client-web/primitives';
import { ListRow } from '../../src/ui/ListRow.js';
import { OverflowMenu } from '../../src/ui/OverflowMenu.js';
import { SettingsLayout, SettingsRow, SettingsSection, SwitchRow } from '../../src/ui/SettingsRow.js';
import '../../src/session-view-styles';
import './design-kit.css';

const appearance = bindAppearance(document, localStorage);
const theme = new URLSearchParams(location.search).get('theme');
if (theme === 'light' || theme === 'dark' || theme === 'system') appearance.set(theme);
const zh = navigator.language.toLowerCase().startsWith('zh');
const words = zh ? {
  title: '设计组件', buttons: '按钮', save: '保存', cancel: '取消', remove: '删除', add: '添加', longButton: '允许今天再多花五美元并继续运行', fields: '表单', perDay: '每日上限', hintDay: '留空表示不限制。',
  perMonth: '每月上限', model: '模型', modelError: '没有这个模型', runs: '每日运行次数', notes: '备注', webhook: '回调地址', copy: '复制', copied: '已复制', tz: '时区',
  settings: '设置', pause: '暂停所有无人值守的工作', pauseHint: '例行任务和安静提醒都不会启动。你自己的消息、正在运行的工作和测试仍会继续。', mode: '处理方式',
  brief: '简洁', steps: '过程', full: '完整', rows: '列表行', primary: '主要', staff: '下属', goalDone: '目标完成', idle: '空闲', table: '价格', tableCaption: '每百万令牌的价格（美元）',
  input: '输入', cacheWrite: '缓存写入', output: '输出', empty: '还没有聊天', emptyHint: '从“助手”开始一个。', startChat: '新聊天', feedback: '状态', noticeInfo: '已保存。',
  noticeWarn: '通知已被阻止', noticeWarnBody: '请在浏览器设置中允许通知。', noticeDanger: '无法保存', spent: '今日花费', runCount: '运行', skipped: '3 次跳过', banner: '团队页面',
  bannerMeta: '5 分钟前更新', show: '展开页面', hide: '收起页面', pageBody: '这里是团队页面的内容，它在列的流中，不会盖住下面的消息。', fold: '更新', segmented: '分段控件', dialog: '对话框',
  openDialog: '打开对话框', dialogTitle: '新助手', dialogBody: '给它起个名字，选择它工作的电脑。', start: '开始', more: '更多操作', confirmTitle: '删除例行任务？', confirmBody: '它的历史记录也会一并删除。',
  confirmAction: '删除例行任务', saved: '已保存', discard: '放弃', disclosure: '详情', moreText: '这是展开后的内容。', pauseRoutine: '暂停', runNow: '现在运行',
  longName: '负责审阅后端缓存策略并跟进上周发布问题的助手', longEnglishName: 'Backend caching review and release follow-up assistant',
} : {
  title: 'Design kit', buttons: 'Buttons', save: 'Save', cancel: 'Cancel', remove: 'Delete', add: 'Add', longButton: 'Allow five more dollars today and keep running', fields: 'Forms', perDay: 'Per day', hintDay: 'Leave empty for no limit.',
  perMonth: 'Per month', model: 'Model', modelError: 'No such model', runs: 'Runs a day', notes: 'Notes', webhook: 'Webhook URL', copy: 'Copy', copied: 'Copied', tz: 'Time zone',
  settings: 'Settings', pause: 'Pause all unattended work', pauseHint: 'Routines and quiet reminders start nothing. Your own messages, running work and Test still go through.', mode: 'Process',
  brief: 'Concise', steps: 'Process', full: 'Full', rows: 'List rows', primary: 'Primary', staff: 'Staff of Atlas', goalDone: 'Goal done', idle: 'Idle', table: 'Prices', tableCaption: 'Prices (USD per million tokens)',
  input: 'Input', cacheWrite: 'Cache write', output: 'Output', empty: 'No chats yet', emptyHint: 'Start one from Assistants.', startChat: 'New chat', feedback: 'Feedback', noticeInfo: 'Saved.',
  noticeWarn: 'Notifications are blocked', noticeWarnBody: 'Allow them in the browser settings.', noticeDanger: 'Could not save', spent: 'Spent today', runCount: 'Runs', skipped: '3 skipped', banner: 'Team page',
  bannerMeta: 'Updated 5m ago', show: 'Show page', hide: 'Hide page', pageBody: 'The team page is in the flow of the column, so it never covers the messages below it.', fold: 'Updates', segmented: 'Segmented control', dialog: 'Dialog',
  openDialog: 'Open dialog', dialogTitle: 'New assistant', dialogBody: 'Give it a name and choose the computer it works on.', start: 'Start', more: 'More actions', confirmTitle: 'Delete routine?', confirmBody: 'Its history goes too.',
  confirmAction: 'Delete routine', saved: 'Saved', discard: 'Discard', disclosure: 'Details', moreText: 'This is what opens.', pauseRoutine: 'Pause', runNow: 'Run now',
  longName: 'Backend caching review and release follow-up assistant', longEnglishName: 'Backend caching review and release follow-up assistant',
};

function Block({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return <Section title={title} level={2} className="kit-block"><div data-section={id} className="kit-surface">{children}</div></Section>;
}

function Buttons() {
  return <>
    <div className="kit-row" data-testid="button-row">
      <Button variant="primary">{words.save}</Button><Button>{words.add}</Button><Button variant="plain">{words.cancel}</Button><Button variant="destructive">{words.remove}</Button><Button disabled>{words.save}</Button>
    </div>
    <div className="kit-row"><Button variant="primary" size="small">{words.save}</Button><Button size="small">{words.add}</Button><Button variant="plain" size="small">{words.cancel}</Button><Button variant="destructive" size="small">{words.remove}</Button></div>
    <div className="kit-row kit-width" style={{ width: 200 }} data-testid="narrow-button"><Button>{words.longButton}</Button></div>
  </>;
}

function Forms() {
  const [dirty, setDirty] = useState(true), [saved, setSaved] = useState(false);
  return <>
    <div className="kit-form">
      <Field label={words.perDay} hint={words.hintDay}><MoneyInput defaultValue="5" suffix="/ d" /></Field>
      <Field label={words.perMonth}><MoneyInput defaultValue="60" /></Field>
      <Field label={words.runs}><NumberInput integer placeholder="0" /></Field>
      <Field label={words.model} error={words.modelError} required><TextInput defaultValue="my-local-model" /></Field>
      <Field label={words.tz}><Select defaultValue="Asia/Shanghai"><option>Asia/Shanghai</option><option>Europe/Berlin</option><option>America/Los_Angeles</option></Select></Field>
      <Field label={words.tz}><Select disabled defaultValue="a"><option value="a">UTC</option></Select></Field>
      <div className="kit-wide"><Field label={words.notes}><TextArea defaultValue={zh ? '第一行\n第二行' : 'First line\nSecond line'} /></Field></div>
      <div className="kit-wide"><Field label={words.webhook}><CopyField value="https://relay.example.test/hooks/3f9a1c7e2b4d" copyLabel={words.copy} copiedLabel={words.copied} /></Field></div>
    </div>
    <SaveBar dirty={dirty} saved={saved} saveLabel={words.save} savedLabel={words.saved} discardLabel={words.discard}
      onSave={() => { setDirty(false); setSaved(true); }} onDiscard={() => { setDirty(false); setSaved(false); }} />
    <div className="kit-row"><Button size="small" data-testid="make-dirty" onClick={() => { setDirty(true); setSaved(false); }}>{words.add}</Button></div>
  </>;
}

function Settings({ width }: { width?: number }) {
  const [paused, setPaused] = useState(false);
  const [mode, setMode] = useState<'brief' | 'steps' | 'full'>('brief');
  return <div className="kit-width" style={width ? { width } : undefined} data-testid={width ? `settings-${width}` : 'settings'}>
    <SettingsLayout>
      <SettingsSection title={words.settings}>
        <SwitchRow label={words.pause} hint={words.pauseHint} checked={paused} onChange={setPaused} />
        <SettingsRow label={words.mode}><SegmentedControl label={words.mode} value={mode} onChange={setMode}
          options={[{ value: 'brief', label: words.brief }, { value: 'steps', label: words.steps }, { value: 'full', label: words.full }]} /></SettingsRow>
        <SettingsRow label={words.perDay} hint={words.hintDay}><Field label={words.perDay}><MoneyInput defaultValue="5" /></Field></SettingsRow>
        <SettingsRow label={words.tz}><Button size="small">{words.add}</Button></SettingsRow>
      </SettingsSection>
    </SettingsLayout>
  </div>;
}

function Rows() {
  const row = (width: number, title: string, subtitle?: string) => <div key={`${width}-${title}`} className="kit-width" style={{ width }} data-testid={`row-${width}`}>
    <ListRow title={title} {...(subtitle ? { subtitle } : {})} trailing={<Badge tone="brand" label={words.primary} collapse />} chevron />
  </div>;
  return <div className="kit-list">
    {row(240, words.longName)}{row(320, words.longName, words.longEnglishName)}{row(390, 'Atlas', words.longEnglishName)}
    <div className="kit-row kit-width" style={{ width: 390 }} data-testid="name-badges">
      <span className="kit-name" style={{ width: '100%' }}><strong style={{ flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{words.longName}</strong>
        <Badge label={words.goalDone} tone="success" /><Badge label={words.staff} /></span>
    </div>
    <div className="kit-row"><Badge label={words.primary} tone="brand" /><Badge label={words.idle} /><Badge label={words.goalDone} tone="success" /><Badge label={words.noticeWarn} tone="warning" /><Badge label={words.noticeDanger} tone="danger" /><Badge label={words.idle} iconOnly /></div>
  </div>;
}

const prices = [
  { model: 'claude-haiku-4-5', input: 1, write: 1.25, read: 0.1, output: 5 }, { model: 'claude-sonnet-4-5', input: 3, write: 3.75, read: 0.3, output: 15 },
  { model: 'gpt-5.1-codex-mini', input: 0.25, write: 0, read: 0.025, output: 2 },
];
function Table({ width, collapse = 'cards' }: { width: number; collapse?: 'cards' | 'scroll' }) {
  return <div className="kit-width" style={{ width }} data-testid={`table-${collapse}-${width}`}>
    <DataTable caption={words.tableCaption} rows={prices} rowKey={row => row.model} collapse={collapse} actionsLabel="·"
      columns={[{ key: 'model', header: words.model }, { key: 'input', header: words.input, numeric: true, render: row => `$${row.input}` },
        { key: 'write', header: words.cacheWrite, numeric: true, render: row => `$${row.write}` }, { key: 'output', header: words.output, numeric: true, render: row => `$${row.output}` }]}
      rowActions={row => <Button size="small" variant="destructive">{`${words.remove}`}<span className="kit-caption" hidden>{row.model}</span></Button>} />
  </div>;
}

function Feedback() {
  return <>
    <EmptyState icon={<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M4 6h16v10H8l-4 4z" /></svg>} title={words.empty} description={words.emptyHint} action={<Button variant="primary">{words.startChat}</Button>} />
    <Notice>{words.noticeInfo}</Notice>
    <Notice tone="warning" title={words.noticeWarn} action={<Button size="small">{words.add}</Button>}>{words.noticeWarnBody}</Notice>
    <Notice tone="danger">{words.noticeDanger}</Notice>
    <StatStrip label={words.spent}><Stat label={words.spent} value="$5.40" /><Stat label={words.runCount} value="7" hint={words.skipped} /><Stat label={words.perMonth} value="$22" /></StatStrip>
    <Skeleton lines={3} /><Skeleton height={40} />
  </>;
}

function Banner() {
  // Opened, the page is a sheet over a phone's whole screen, so a phone's banner starts closed and the rest of the page stays in reach.
  const [open, setOpen] = useState(() => !matchMedia('(max-width: 600px)').matches);
  return <div className="kit-column" data-testid="banner-column">
    <PinnedBanner title={words.banner} summary={words.bannerMeta} expanded={open} onToggle={setOpen} expandLabel={words.show} collapseLabel={words.hide}><p>{words.pageBody}</p></PinnedBanner>
    <div className="kit-body" data-testid="banner-content"><p>{words.pageBody}</p><p>{words.pageBody}</p></div>
  </div>;
}

function Fold() {
  return <>
    <ActivityGroup summary={words.fold} count={4}><li>Standing instructions updated</li><li>Routine "weekday-briefing" ran</li><li>Used 11 tools</li><li>Reviewer answered</li></ActivityGroup>
    <Disclosure summary={words.disclosure} defaultOpen><p style={{ margin: 0 }}>{words.moreText}</p></Disclosure>
  </>;
}

function Segmented({ width }: { width: number }) {
  const [value, set] = useState('a');
  return <div className="kit-width" style={{ width }} data-testid={`segmented-${width}`}>
    <SegmentedControl label={words.segmented} value={value} onChange={set} options={[
      { value: 'a', label: zh ? '最近活动' : 'Recent activity' }, { value: 'b', label: zh ? '全部助手' : 'All assistants' }, { value: 'c', label: zh ? '需要你' : 'Needs you' }]} />
  </div>;
}

function Overlays() {
  const [open, setOpen] = useState(new URLSearchParams(location.search).has('dialog'));
  return <div className="kit-row">
    <Button data-testid="open-dialog" onClick={() => setOpen(true)}>{words.openDialog}</Button>
    <OverflowMenu label={words.more} cancelLabel={words.cancel} actions={[{ label: words.remove, destructive: true, onSelect: () => {}, confirm: { title: words.confirmTitle, message: words.confirmBody, actionLabel: words.confirmAction } },
      { label: words.pauseRoutine, onSelect: () => {} }, { label: words.runNow, onSelect: () => {} }]} />
    <Toggle checked label={words.pause} onChange={() => {}} />
    <Dialog open={open} title={words.dialogTitle} onClose={() => setOpen(false)} footer={<><Button variant="plain" onClick={() => setOpen(false)}>{words.cancel}</Button><Button variant="primary" onClick={() => setOpen(false)}>{words.start}</Button></>}>
      <Field label={words.model}><TextInput /></Field><p>{words.dialogBody}</p>
    </Dialog>
  </div>;
}

createRoot(document.getElementById('root')!).render(<LocaleProvider language={bindLanguage(document, localStorage, window)}>
  <main className="kit-page">
    <h1 className="kit-title">{words.title}</h1>
    <Block id="buttons" title={words.buttons}><Buttons /></Block>
    <Block id="forms" title={words.fields}><Forms /></Block>
    <Block id="settings" title={words.settings}><Settings /><Settings width={360} /></Block>
    <Block id="rows" title={words.rows}><Rows /></Block>
    <Block id="tables" title={words.table}><Table width={900} /><Table width={390} /><Table width={390} collapse="scroll" /></Block>
    <Block id="feedback" title={words.feedback}><Feedback /></Block>
    <Block id="banner" title={words.banner}><Banner /></Block>
    <Block id="fold" title={words.fold}><Fold /></Block>
    <Block id="segmented" title={words.segmented}><Segmented width={900} /><Segmented width={360} /><Segmented width={240} /></Block>
    <Block id="overlays" title={words.dialog}><Overlays /></Block>
  </main>
</LocaleProvider>);
