import { useEffect, useState } from 'react'
import type { ThreadProjectSummary } from '../../../shared/types/thread'
import { useThreadStore } from '../../store/thread.store'
import { useTranslation } from 'react-i18next'
import { Button, Dialog, ErrorState, TextField } from '../../ui'
import { humanizeError } from '../../utils/humanizeError'
import { DelegationScopeSettings } from '../Delegation/DelegationScopeSettings'

export function ThreadProjectSettingsDialog({ project, unavailable, onClose, returnFocusTo }: { project: ThreadProjectSummary; unavailable: boolean; onClose(): void; returnFocusTo?: () => HTMLElement | null }) {
  const { t } = useTranslation('thread')
  const scope = `thread:${project.projectId}`
  const [relinkPath, setRelinkPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [directoryMissing, setDirectoryMissing] = useState(unavailable)

  useEffect(() => {
    setDirectoryMissing(unavailable)
  }, [unavailable])

  const applyRelink = async () => {
    setBusy(true)
    setError('')
    try {
      await window.oxe.thread!.relinkProject(project.projectId, relinkPath.trim())
      await useThreadStore.getState().loadProjects()
      await useThreadStore.getState().load()
      setDirectoryMissing(false)
      setRelinkPath('')
    } catch (cause) {
      setError(humanizeError(cause, t('projectSettings.saveFailed')))
    } finally {
      setBusy(false)
    }
  }

  const needsRelink = unavailable || directoryMissing
  return <Dialog size="md" closeLabel={t('common.close')} title={t('projectSettings.title', { name: project.displayName })}
    description={t('projectSettings.description')} onClose={onClose} returnFocusTo={returnFocusTo}>
    <div className="thread-project-settings-body thread-create-body thread-project-settings">
      <div className="thread-create-section">
        <strong>{t('projectSettings.directory')}</strong>
        <p className="thread-project-current-path" title={project.contexts[0]?.rootPath}>{project.contexts[0]?.rootPath}</p>
        {needsRelink && <ErrorState compact title={t('projectSettings.unavailable')} />}
        <details className="thread-project-relink" open={needsRelink || undefined}>
          <summary>{needsRelink ? t('projectSettings.relinkMissing') : t('projectSettings.change')}</summary>
          <label>{t('projectSettings.newDirectory')}<TextField aria-label={t('projectSettings.newDirectoryLabel')} value={relinkPath} onChange={event => setRelinkPath(event.target.value)} placeholder={t('projectSettings.newDirectoryPlaceholder')} /></label>
          <Button size="sm" disabled={busy || !relinkPath.trim()} onClick={() => void applyRelink()}>{t('projectSettings.relink')}</Button>
        </details>
        {error && <ErrorState compact title={error} />}
      </div>
      <div className="thread-create-section">
        <DelegationScopeSettings
          key={scope}
          compact
          scopeId={scope}
          currentRootPath={project.contexts[0]?.rootPath}
          currentName={project.displayName}
          unavailable={needsRelink}
          onDirectoryMissing={() => setDirectoryMissing(true)}
          onChanged={() => { void useThreadStore.getState().loadProjects() }}
        />
      </div>
    </div>
  </Dialog>
}
