import { useId, useMemo, useState, type FormEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Smile, Trash2 } from 'lucide-react'
import type { AgentFaceConfig } from '../../../shared/types/oxe-agents'
import { useOxeAgentsStore, type OxePersonalAgentView } from '../../store/oxe-agents.store'
import { Button, ConfirmDialog, InfoHint, TextArea, TextField } from '../../ui'
import { MascotFacePicker, SergipeMascot } from './mascots'
import { discardAgentDrafts, useIdentityDraft } from './agentDrafts'
import { AgentDraftError } from './AgentDraftError'
import styles from './AgentStudioCanvas.module.css'

function facesEqual(a: AgentFaceConfig, b: AgentFaceConfig): boolean {
  return a.shape === b.shape && a.color.toLowerCase() === b.color.toLowerCase() && a.eyeStyle === b.eyeStyle
}

export interface AgentIdentityBriefTabProps {
  agent: OxePersonalAgentView
  onDeleted: (agentId: string) => void
}

export function AgentIdentityBriefTab({ agent, onDeleted }: AgentIdentityBriefTabProps): ReactElement {
  const { t, i18n } = useTranslation('thread')
  const locale = i18n.language === 'pt-BR' ? 'pt-BR' : 'en'
  const updateAgent = useOxeAgentsStore(state => state.update)
  const removeAgent = useOxeAgentsStore(state => state.remove)
  const briefInputId = useId()

  const { draft, edit, clear, expectedRevision, fail, saveError } = useIdentityDraft(agent)
  const { name, role, face, brief } = { ...agent, ...draft }
  const [facePickerOpen, setFacePickerOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savedNotice, setSavedNotice] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const dirty = useMemo(
    () =>
      name.trim() !== agent.name ||
      role.trim() !== agent.role ||
      !facesEqual(face, agent.face) ||
      brief !== agent.brief,
    [agent, brief, face, name, role]
  )

  const handleRevert = (): void => {
    clear()
    setFacePickerOpen(false)
    setSavedNotice(false)
  }

  const handleSave = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const trimmedName = name.trim()
    if (!trimmedName || !draft || saving) return
    setSaving(true)
    setSavedNotice(false)
    try {
      const patch = { name: trimmedName, role: role.trim(), face, brief, expectedRevision }
      const updated = await updateAgent(agent.id, patch)
      if (!updated) fail(useOxeAgentsStore.getState().error || t('oxeAgents.sidebar.draftSaveFailed'))
      else if (clear()) setSavedNotice(true)
    } finally {
      setSaving(false)
    }
  }

  const handleDeleteConfirm = async (): Promise<void> => {
    if (deleting) return
    setDeleting(true)
    try {
      const removed = await removeAgent(agent.id)
      if (removed) {
        discardAgentDrafts(agent.id)
        setConfirmDelete(false)
        onDeleted(agent.id)
      }
    } finally {
      setDeleting(false)
    }
  }

  return (
    <form
      className={styles.pageForm}
      data-testid="agent-identity-brief-tab"
      onSubmit={event => { void handleSave(event) }}
    >
      <div className={styles.identitySplit}>
        <div className={styles.identityBriefCol}>
          <div className={styles.briefArea}>
            <div className={styles.fieldGroup}>
              <div className={styles.labelRow}>
                <label htmlFor={briefInputId} className={styles.fieldLabel}>{t('oxeAgents.identity.briefLabel')}</label>
                <InfoHint content={t('oxeAgents.identity.briefHint')} />
              </div>
              <TextArea
                id={briefInputId}
                rows={16}
                value={brief}
                onChange={event => { edit({ ...draft, brief: event.currentTarget.value }); setSavedNotice(false) }}
                placeholder={t('oxeAgents.identity.briefPlaceholder')}
              />
            </div>
          </div>
        </div>

        <aside className={styles.identityMetaCol}>
          <TextField
            label={t('oxeAgents.identity.nameLabel')}
            value={name}
            onChange={event => { edit({ ...draft, name: event.currentTarget.value }); setSavedNotice(false) }}
            placeholder={t('oxeAgents.identity.namePlaceholder')}
          />
          <TextField
            label={t('oxeAgents.identity.roleLabel')}
            value={role}
            onChange={event => { edit({ ...draft, role: event.currentTarget.value }); setSavedNotice(false) }}
            placeholder={t('oxeAgents.identity.rolePlaceholder')}
          />

          <div className={styles.mascotRow}>
            <div className={styles.mascotPreviewLeft}>
              <SergipeMascot face={face} size={32} state={agent.state ?? 'idle'} decorative />
              <div className={styles.homePathMeta}>
                <span className={styles.homePathLabel}>{t('oxeAgents.identity.mascotLabel')}</span>
                <span className={styles.homePathHint}>{name.trim() || agent.name}</span>
              </div>
            </div>
            <Button
              variant="secondary"
              size="sm"
              icon={<Smile size={14} aria-hidden="true" />}
              aria-expanded={facePickerOpen}
              onClick={() => setFacePickerOpen(open => !open)}
            >
              {t('oxeAgents.identity.changeFace')}
            </Button>
          </div>

          {facePickerOpen && (
            <div className={styles.pickerBox} data-testid="canvas-face-picker">
              <MascotFacePicker
                value={face}
                onChange={next => { edit({ ...draft, face: next }); setSavedNotice(false) }}
                agentName={name}
                locale={locale}
              />
            </div>
          )}

          <div className={styles.homePathRow}>
            <div className={styles.labelRow}>
              <span className={styles.homePathLabel}>{t('oxeAgents.identity.homePathLabel')}</span>
              <InfoHint content={t('oxeAgents.identity.homePathHint')} />
            </div>
            <code className={styles.homePathCode}>{`~/.oxespace/agents/${agent.slug}`}</code>
          </div>
        </aside>
      </div>

      {saveError && <AgentDraftError message={saveError} />}
      <div className={styles.formFooter}>
        <Button
          variant="ghost"
          size="sm"
          icon={<Trash2 size={14} aria-hidden="true" />}
          className={styles.dangerGhost}
          onClick={() => setConfirmDelete(true)}
        >
          {t('oxeAgents.identity.deleteAgent')}
        </Button>

        <div className={styles.footerRight}>
          {savedNotice && <span className={styles.savedNote}>{t('oxeAgents.identity.saved')}</span>}
          {dirty && (
            <Button variant="ghost" size="sm" disabled={saving} onClick={handleRevert}>
              {t('oxeAgents.identity.revert')}
            </Button>
          )}
          <Button
            type="submit"
            variant="primary"
            size="sm"
            loading={saving}
            disabled={!dirty || !name.trim()}
          >
            {t('oxeAgents.identity.saveChanges')}
          </Button>
        </div>
      </div>

      {confirmDelete && (
        <ConfirmDialog
          title={t('oxeAgents.identity.deleteTitle', { name: agent.name })}
          description={t('oxeAgents.identity.deleteDescription', { slug: agent.slug })}
          confirmLabel={t('oxeAgents.identity.deleteAgent')}
          cancelLabel={t('common.cancel')}
          danger
          busy={deleting}
          onConfirm={() => { void handleDeleteConfirm() }}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
    </form>
  )
}
