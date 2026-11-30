import { useCallback, useEffect, useMemo, useState } from 'react';
import { RemoteChainClient } from '@orchardworks/agent-client';
import type { ChainAction, Skill } from '@orchardworks/agent-remote-protocol';
import { Button, DataTable, EmptyState, Field, SaveBar, TextArea, TextInput } from '@orchardworks/agent-client-web/primitives';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { workspaceFetch } from '../../kernel/workspace-access.js';
import { SettingsBody, SettingsItem, SettingsList, SettingsLoading, SettingsNote, SettingsSection } from '../../ui/SettingsRow.js';

const REFRESH_MS = 15_000;
type LibraryClient = Pick<RemoteChainClient, 'list' | 'act'>;

/**
 * Settings > Skills: the account's skill library. Every skill a bot saves is in force at once, so the person reads, edits, restores an
 * earlier version or deletes here. Files are kept as they are when a skill is edited.
 */
export function SkillsSettings({ baseUrl, client: given }: { baseUrl: string; client?: LibraryClient }) {
  const t = useTranslate();
  const client = useMemo(() => given ?? new RemoteChainClient(baseUrl, workspaceFetch), [given, baseUrl]);
  const [skills, setSkills] = useState<Skill[]>(), [open, setOpen] = useState<string>(), [failed, setFailed] = useState(false), [busy, setBusy] = useState(false), [confirm, setConfirm] = useState<string>(), [savedSkill, setSavedSkill] = useState<string>();
  const load = useCallback(async () => { try { const view = await client.list(); if (view.library) setSkills(view.library.skills); } catch { setFailed(true); } }, [client]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);
  const act = async (action: ChainAction) => {
    if (busy) return;
    setBusy(true); setFailed(false);
    try { await client.act(action); setConfirm(undefined); setSavedSkill(action.action === 'skill_save' ? action.name : undefined); } catch { setFailed(true); } finally { setBusy(false); await load(); }
  };
  const title = t('library.skills.title');
  if (!skills) return failed ? <SettingsSection title={title}><SettingsNote tone="danger">{t('library.skills.failed')}</SettingsNote></SettingsSection> : <SettingsLoading title={title} />;
  const by = (name?: string) => name ?? t('library.skills.byPerson');
  return <SettingsSection title={title}>
    <SettingsNote>{t('library.skills.hint')}</SettingsNote>
    {skills.length ? <SettingsList label={title}>
      {skills.map(skill => <SettingsItem key={skill.name} data-skill={skill.name} title={skill.name} meta={skill.via === 'review' ? `${t('library.skills.meta', { version: skill.version, by: by(skill.by) })} · ${t('library.review.onReview')}` : t('library.skills.meta', { version: skill.version, by: by(skill.by) })}
        actions={<Button size="small" aria-expanded={open === skill.name} onClick={() => setOpen(open === skill.name ? undefined : skill.name)}>{open === skill.name ? t('library.skills.close') : t('library.skills.open')}</Button>}>
        <p className="lab-setting-item-body">{skill.description}</p>
        {open === skill.name ? <SkillEditor key={skill.version} skill={skill} busy={busy} confirm={confirm === skill.name} saved={savedSkill === skill.name}
          save={edit => void act({ action: 'skill_save', name: skill.name, ...edit, ...(skill.files.length ? { files: skill.files } : {}) })}
          restore={version => void act({ action: 'skill_restore', name: skill.name, version })}
          remove={() => confirm === skill.name ? void act({ action: 'skill_delete', name: skill.name }) : setConfirm(skill.name)} by={by} /> : null}
      </SettingsItem>)}
    </SettingsList> : <SettingsBody><EmptyState title={t('library.skills.empty')} /></SettingsBody>}
    {failed ? <SettingsNote tone="danger">{t('library.skills.failed')}</SettingsNote> : null}
  </SettingsSection>;
}

function SkillEditor({ skill, busy, confirm, saved, save, restore, remove, by }: { skill: Skill; busy: boolean; confirm: boolean; saved: boolean; save(edit: { description: string; body: string }): void;
  restore(version: number): void; remove(): void; by(name?: string): string }) {
  const t = useTranslate();
  const [description, setDescription] = useState(skill.description), [body, setBody] = useState(skill.body);
  const changed = description.trim() !== skill.description || body !== skill.body;
  const commit = () => { if (changed && description.trim() && body.trim()) save({ description: description.trim().replace(/\s+/g, ' '), body }); };
  const history = [...skill.history].reverse();
  return <form className="lab-skill-editor" aria-label={skill.name} onSubmit={event => { event.preventDefault(); commit(); }}>
    <Field label={t('library.skills.description')}><TextInput value={description} maxLength={300} onChange={event => setDescription(event.target.value)} /></Field>
    <Field label={t('library.skills.body')}><TextArea value={body} rows={10} maxRows={16} maxLength={32768} onChange={event => setBody(event.target.value)} /></Field>
    {skill.files.length ? <p className="lab-setting-item-body">{t('library.skills.files', { paths: skill.files.map(file => file.path).join(', ') })}</p> : null}
    <SaveBar dirty={changed} saving={busy} saved={saved} onSave={commit} onDiscard={() => { setDescription(skill.description); setBody(skill.body); }}
      saveLabel={t('library.skills.save')} savedLabel={t('common.saved')} discardLabel={t('common.discard')} />
    <div><Button variant="destructive" size="small" disabled={busy} onClick={remove}>{confirm ? t('library.skills.confirmDelete', { name: skill.name }) : t('library.skills.delete')}</Button></div>
    {history.length ? <DataTable caption={t('library.skills.history')} rows={history} rowKey={revision => String(revision.version)}
      columns={[{ key: 'version', header: t('library.skills.history'), render: revision => t('library.skills.revision', { version: revision.version, by: by(revision.by) }) }]}
      rowActions={revision => <Button size="small" disabled={busy} onClick={() => restore(revision.version)}>{t('library.skills.restore', { version: revision.version })}</Button>} /> : null}
  </form>;
}
