import { useCallback, useEffect, useMemo, useState } from 'react';
import { RemoteChainClient } from '@orchardworks/agent-client';
import type { ChainAction, Skill } from '@orchardworks/agent-remote-protocol';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { workspaceFetch } from '../../kernel/workspace-access.js';

const REFRESH_MS = 15_000;
type LibraryClient = Pick<RemoteChainClient, 'list' | 'act'>;

/**
 * Settings > Skills: the account's skill library. Every skill a bot saves is in force at once, so the person reads, edits, restores an
 * earlier version or deletes here. Files are kept as they are when a skill is edited.
 */
export function SkillsSettings({ baseUrl, client: given }: { baseUrl: string; client?: LibraryClient }) {
  const t = useTranslate();
  const client = useMemo(() => given ?? new RemoteChainClient(baseUrl, workspaceFetch), [given, baseUrl]);
  const [skills, setSkills] = useState<Skill[]>(), [open, setOpen] = useState<string>(), [failed, setFailed] = useState(false), [busy, setBusy] = useState(false), [confirm, setConfirm] = useState<string>();
  const load = useCallback(async () => { try { const view = await client.list(); if (view.library) setSkills(view.library.skills); } catch { setFailed(true); } }, [client]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);
  const act = async (action: ChainAction) => {
    if (busy) return;
    setBusy(true); setFailed(false);
    try { await client.act(action); setConfirm(undefined); } catch { setFailed(true); } finally { setBusy(false); await load(); }
  };
  if (!skills) return failed ? <p role="alert">{t('library.skills.failed')}</p> : null;
  const by = (name?: string) => name ?? t('library.skills.byPerson');
  return <div className="lab-library">
    {skills.length ? <ul className="lab-library-list" aria-label={t('library.skills.title')}>
      {skills.map(skill => <li key={skill.name} data-skill={skill.name}>
        <div className="lab-library-head">
          <strong>{skill.name}</strong> <small>{t('library.skills.meta', { version: skill.version, by: by(skill.by) })}</small>
          <p>{skill.description}</p>
          <button type="button" className="lab-assistant-action" aria-expanded={open === skill.name} onClick={() => setOpen(open === skill.name ? undefined : skill.name)}>
            {open === skill.name ? t('library.skills.close') : t('library.skills.open')}</button>
        </div>
        {open === skill.name ? <SkillEditor key={skill.version} skill={skill} busy={busy} confirm={confirm === skill.name}
          save={edit => void act({ action: 'skill_save', name: skill.name, ...edit, ...(skill.files.length ? { files: skill.files } : {}) })}
          restore={version => void act({ action: 'skill_restore', name: skill.name, version })}
          remove={() => confirm === skill.name ? void act({ action: 'skill_delete', name: skill.name }) : setConfirm(skill.name)} by={by} /> : null}
      </li>)}
    </ul> : <p className="lab-assistant-empty">{t('library.skills.empty')}</p>}
    {failed ? <p role="alert">{t('library.skills.failed')}</p> : null}
  </div>;
}

function SkillEditor({ skill, busy, confirm, save, restore, remove, by }: { skill: Skill; busy: boolean; confirm: boolean; save(edit: { description: string; body: string }): void;
  restore(version: number): void; remove(): void; by(name?: string): string }) {
  const t = useTranslate();
  const [description, setDescription] = useState(skill.description), [body, setBody] = useState(skill.body);
  const changed = description.trim() !== skill.description || body !== skill.body;
  return <form className="lab-library-editor" onSubmit={event => { event.preventDefault(); if (changed && description.trim() && body.trim()) save({ description: description.trim().replace(/\s+/g, ' '), body }); }}>
    <label>{t('library.skills.description')}<input value={description} maxLength={300} onChange={event => setDescription(event.target.value)} /></label>
    <label>{t('library.skills.body')}<textarea value={body} rows={10} maxLength={32768} onChange={event => setBody(event.target.value)} /></label>
    {skill.files.length ? <p className="lab-setting-note">{t('library.skills.files', { paths: skill.files.map(file => file.path).join(', ') })}</p> : null}
    <div className="lab-library-actions">
      <button type="submit" className="lab-assistant-action" disabled={busy || !changed}>{t('library.skills.save')}</button>
      <button type="button" className="lab-assistant-action" disabled={busy} onClick={remove}>{confirm ? t('library.skills.confirmDelete', { name: skill.name }) : t('library.skills.delete')}</button>
    </div>
    {skill.history.length ? <section aria-label={t('library.skills.history')}><h5>{t('library.skills.history')}</h5>
      <ul>{[...skill.history].reverse().map(revision => <li key={revision.version}><small>{t('library.skills.revision', { version: revision.version, by: by(revision.by) })}</small>
        <button type="button" className="lab-assistant-action" disabled={busy} onClick={() => restore(revision.version)}>{t('library.skills.restore', { version: revision.version })}</button></li>)}</ul>
    </section> : null}
  </form>;
}
