import type { SessionFile } from '@orchardworks/agent-client';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { DetailRow, DetailsEmpty, DetailsRows } from './details-kit.js';

const fileName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || path;

/** The files the loaded conversation changed or shared, newest first; a changed file that still exists opens in the file preview. */
export function FilesList({ files, onOpen }: { files: readonly SessionFile[]; onOpen?(file: SessionFile, trigger: HTMLElement): void }) {
  const t = useTranslate();
  if (!files.length) return <DetailsEmpty>{t('details.noFiles')}</DetailsEmpty>;
  const kind = (file: SessionFile) => file.source !== 'change' ? t('details.fileShared')
    : file.change === 'added' ? t('details.fileAdded') : file.change === 'deleted' ? t('details.fileDeleted') : file.change === 'renamed' ? t('details.fileRenamed') : t('details.fileModified');
  return <DetailsRows>{files.map(file => {
    const counts = file.additions || file.deletions ? ` · +${file.additions ?? 0} −${file.deletions ?? 0}` : '';
    return <DetailRow key={`${file.source}:${file.path}`} title={fileName(file.path)} subtitle={`${kind(file)}${counts}`} attrs={{ 'data-change': file.change ?? file.source, title: file.path }}
      {...(onOpen && file.source === 'change' && file.change !== 'deleted' ? { onOpen: (trigger: HTMLElement) => onOpen(file, trigger) } : {})} />;
  })}</DetailsRows>;
}
