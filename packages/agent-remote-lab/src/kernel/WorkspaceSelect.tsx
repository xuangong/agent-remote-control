import { errorWords } from '@orchardworks/agent-client';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { SessionDirectoryClient, SessionWorkspace } from './directory-client.js';
import { useFeedbackToast } from './Toast.js';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { Button, Field, Select } from '@orchardworks/agent-client-web/primitives';
import { IconButton } from '../ui/IconButton.js';
const WorkspaceFolderPicker = lazy(() => import('./WorkspaceFolderPicker.js').then(module => ({ default: module.WorkspaceFolderPicker })));

export interface WorkspaceSelection { workspaceId?: string; path?: string }
interface Scope { directory: SessionDirectoryClient; providerId: string }
interface WorkspaceCatalog extends Scope { workspaces: SessionWorkspace[]; loading: boolean; failure?: string }

/** A selection carries the Host's path, including for a registered workspace. */
export function WorkspaceSelect({ directory, providerId, disabled, value, onChange, canBrowse = true, required = false }: {
  directory: SessionDirectoryClient; providerId: string; disabled: boolean; value: WorkspaceSelection;
  onChange(value: WorkspaceSelection): void; canBrowse?: boolean; required?: boolean;
}) {
  const t = useTranslate();
  const [browsing, setBrowsing] = useState<Scope>();
  const [catalog, setCatalog] = useState<WorkspaceCatalog>();
  const [retry, setRetry] = useState(0);
  const browseButton = useRef<HTMLButtonElement>(null);
  const current = catalog?.directory === directory && catalog.providerId === providerId ? catalog : undefined;
  const workspaces = current?.workspaces ?? [], loading = current?.loading ?? !!providerId, failure = current?.failure;
  useFeedbackToast(t('sessions.workspace.listTitle'), failure);
  useEffect(() => {
    let retired = false;
    setBrowsing(undefined);
    setCatalog({ directory, providerId, workspaces: [], loading: !!providerId });
    if (!providerId) return;
    void directory.workspaces(providerId).then(result => {
      if (!retired) setCatalog({ directory, providerId, workspaces: result.workspaces, loading: false });
    }).catch(error => {
      if (!retired) setCatalog({ directory, providerId, workspaces: [], loading: false,
        failure: errorWords(error, t, 'sessions.workspace.loadFailed') });
    });
    return () => { retired = true; };
  }, [directory, providerId, retry]);
  return <div className="lab-workspace-selection">
    <Field label={t('sessions.workspace.label')} required={required}>
      <div className="lab-workspace-field">
        <Select value={value.workspaceId ?? (value.path ? '__custom_folder' : '')}
          disabled={disabled || loading || !providerId} onChange={event => {
            const workspace = workspaces.find(item => item.id === event.target.value);
            onChange(workspace ? { workspaceId: workspace.id, path: workspace.path } : {});
          }}>
          <option value="">{required ? t('sessions.workspace.choose') : t('sessions.workspace.hostDefault')}</option>
          {!value.workspaceId && value.path ? <option value="__custom_folder">{value.path}</option> : null}
          {workspaces.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name} · {workspace.path}</option>)}
        </Select>
        {canBrowse && providerId !== 'dsh' ? <IconButton ref={browseButton} icon="folder" label={t('sessions.workspace.browse')} disabled={disabled || loading || !providerId} onClick={() => setBrowsing({ directory, providerId })} /> : null}
      </div>
    </Field>
    {browsing?.directory === directory && browsing.providerId === providerId && canBrowse && !disabled
      ? <Suspense fallback={null}><WorkspaceFolderPicker directory={directory} providerId={providerId} workspaces={workspaces} opener={browseButton}
          initialPath={value.path ?? workspaces.find(workspace => workspace.id === value.workspaceId)?.path}
          onClose={() => setBrowsing(undefined)} onSelect={path => { onChange({ path }); setBrowsing(undefined); }} /></Suspense> : null}
    {failure ? <p className="lab-control-note" role="alert">{failure} <Button variant="plain" size="small" disabled={disabled} onClick={() => setRetry(value => value + 1)}>{t('sessions.workspace.retry')}</Button></p> : null}
  </div>;
}
