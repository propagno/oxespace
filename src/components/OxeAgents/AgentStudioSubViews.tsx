import { agentModeEnabled } from '../../app/agentMode'
import { useEffect, useId, useState, type FormEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Bot, ExternalLink, MessageSquare, Play } from 'lucide-react'
import type { CustomAgentDefinition } from '../../../shared/types/custom-agents'
import type { AgentFaceConfig, OxeAgentWorkspaceScope } from '../../../shared/types/oxe-agents'
import type { ConversationThread, ThreadProvider } from '../../../shared/types/thread'
import { useOxeAgentsStore, type OxePersonalAgentView } from '../../store/oxe-agents.store'
import { Badge, Button, EmptyState, InfoHint, SectionLabel, Select, SegmentedControl, TextArea, TextField } from '../../ui'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { displayThreadTitle } from '../Threads/threadTitle'
import { DEFAULT_AGENT_FACE, MascotFacePicker, SergipeMascot } from './mascots'
import { formatRelativeTimePt } from './OxeAgentsStudio'
import styles from './AgentStudioCanvas.module.css'

const PROVIDER_OPTIONS: Array<{ value: ThreadProvider; label: string }> = [
  { value: 'claude', label: 'Claude' },
  { value: 'codex', label: 'Codex' },
  { value: 'antigravity', label: 'Antigravity' }
]

export function AgentConversationsList({
  agent,
  conversations,
  onOpenConversation,
  onNewConversation
}: {
  agent: OxePersonalAgentView
  conversations: readonly ConversationThread[]
  onOpenConversation: (threadId: string) => void
  onNewConversation: () => void
}): ReactElement {
  const { t } = useTranslation('thread')

  if (conversations.length === 0) {
    return (
      <div className={styles.card} data-testid="agent-conversations-list">
        <EmptyState
          compact
          title={t('oxeAgents.canvas.conversationsTitle', { name: agent.name })}
          actions={
            <Button variant="primary" size="sm" icon={<Play size={13} aria-hidden="true" />} onClick={onNewConversation}>
              {t('oxeAgents.canvas.newConversation')}
            </Button>
          }
        >
          {t('oxeAgents.canvas.conversationsEmpty')}
        </EmptyState>
      </div>
    )
  }

  return (
    <section className={styles.fieldStack} data-testid="agent-conversations-list">
      <SectionLabel as="h3">{t('oxeAgents.canvas.conversationsTitle', { name: agent.name })}</SectionLabel>
      <div className={styles.convList}>
        {conversations.map(thread => (
          <Button
            key={thread.id}
            variant="ghost"
            size="sm"
            className={styles.convRow}
            onClick={() => onOpenConversation(thread.id)}
          >
            <span className={styles.convRowMain}>
              {thread.provider ? <AgentProviderIcon provider={thread.provider} size={14} /> : <MessageSquare size={14} aria-hidden="true" />}
              <span className={styles.convTitle}>{displayThreadTitle(thread.title)}</span>
              {thread.status === 'running' && <Badge intent="info">{t('oxeAgents.status.working', { count: 1 })}</Badge>}
              {thread.status === 'approval' && <Badge intent="attention">{t('oxeAgents.status.needsYou')}</Badge>}
            </span>
            <span className={styles.convAge}>{formatRelativeTimePt(thread.updatedAt)}</span>
          </Button>
        ))}
      </div>
    </section>
  )
}

export function AgentWorkspaceDetail({
  agent,
  onStartChat,
  onOpenInCode
}: {
  agent: CustomAgentDefinition
  onStartChat: (agent: CustomAgentDefinition) => void
  onOpenInCode?: (sourcePath: string) => void
}): ReactElement {
  const { t } = useTranslation('thread')

  return (
    <div className={styles.container} data-testid="workspace-agent-detail">
      <header className={styles.headerCard}>
        <div className={styles.headerIdentity}>
          <div className={styles.mascotHalo}>
            <Bot size={28} aria-hidden="true" />
          </div>
          <div className={styles.identityCopy}>
            <h2 className={styles.agentTitle}>{agent.name}</h2>
            {agent.description && <p className={styles.agentRole}>{agent.description}</p>}
            <div className={styles.pillStrip}>
              <Badge intent="neutral">{`.${agent.source}`}</Badge>
              <Badge intent="neutral">{t('oxeAgents.workspace.badgeReadOnly')}</Badge>
              <span className={styles.pill}>{agent.mode}</span>
              {agent.model && <span className={styles.pill}>{agent.model}</span>}
            </div>
          </div>
        </div>
        <div className={styles.headerActions}>
          {onOpenInCode && (
            <Button
              variant="secondary"
              size="sm"
              className={styles.secondaryAction}
              icon={<ExternalLink size={14} aria-hidden="true" />}
              onClick={() => onOpenInCode(agent.sourcePath)}
            >
              {t('oxeAgents.workspace.openInCode')}
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            className={styles.primaryAction}
            icon={<Play size={14} aria-hidden="true" />}
            onClick={() => onStartChat(agent)}
          >
            {t('oxeAgents.startChat')}
          </Button>
        </div>
      </header>

      <section className={styles.pageForm}>
        <div className={styles.homePathRow}>
          <span className={styles.homePathLabel}>{t('oxeAgents.workspace.sourceLabel')}</span>
          <code className={styles.homePathCode}>{agent.sourcePath}</code>
        </div>

        <div className={styles.fieldStack}>
          <SectionLabel as="h3">{t('oxeAgents.workspace.instructionsLabel')}</SectionLabel>
          <pre className={styles.instructionsPre}>
            {agent.instructions.trim() || t('oxeAgents.workspace.instructionsEmpty')}
          </pre>
        </div>

        {agent.handoffs.length > 0 && (
          <div className={styles.fieldStack}>
            <SectionLabel as="h3">{t('oxeAgents.workspace.handoffsLabel')}</SectionLabel>
            <div className={styles.handoffGrid}>
              {agent.handoffs.map((handoff, index) => (
                <Badge key={`${handoff.label}-${index}`} intent="neutral">
                  {handoff.label}
                  {handoff.agent ? ` → ${handoff.agent}` : handoff.mode ? ` → ${handoff.mode}` : ''}
                </Badge>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  )
}

export function AgentCreateCanvas({
  onCreated,
  onCancel
}: {
  onCreated: (agent: OxePersonalAgentView) => void
  onCancel?: () => void
}): ReactElement {
  const { t, i18n } = useTranslation('thread')
  const locale = i18n.language === 'pt-BR' ? 'pt-BR' : 'en'
  const createAgent = useOxeAgentsStore(state => state.create)
  const briefInputId = useId()

  const [name, setName] = useState('')
  const [role, setRole] = useState('')
  const [face, setFace] = useState<AgentFaceConfig>(DEFAULT_AGENT_FACE)
  const [provider, setProvider] = useState<ThreadProvider>('claude')
  const [workspaceScope, setWorkspaceScope] = useState<OxeAgentWorkspaceScope>(agentModeEnabled ? 'personal' : 'active')
  const [model, setModel] = useState('')
  const [models, setModels] = useState<{ label: string; value: string }[]>([])
  useEffect(() => {
    if (!agentModeEnabled || !window.oxe?.thread?.providerModels) return
    let live = true
    void window.oxe.thread.providerModels(provider).then(catalog => {
      if (live) setModels(catalog.models.map(entry => ({ label: entry.label, value: entry.id })))
    }).catch(() => { if (live) setModels([]) })
    return () => { live = false }
  }, [provider])
  const [brief, setBrief] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const handleSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed || submitting) return
    setSubmitting(true)
    try {
      const created = await createAgent({
        name: trimmed,
        role: role.trim(),
        face,
        provider,
        ...(model ? { model } : {}),
        workspaceScope,
        brief
      })
      if (created) onCreated(created)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      className={styles.container}
      data-testid="agent-create-canvas"
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || submitting || !onCancel) return
        event.preventDefault()
        event.stopPropagation()
        onCancel()
      }}
    >
      <header className={styles.headerCard}>
        <div className={styles.headerIdentity}>
          <div className={styles.mascotHalo}>
            <SergipeMascot face={face} size={48} state="idle" decorative />
          </div>
          <div className={styles.identityCopy}>
            <div className={styles.titleRow}>
              <h2 className={styles.agentTitle}>{t('oxeAgents.canvas.createTitle')}</h2>
              <InfoHint content={t('oxeAgents.canvas.createSubtitle')} />
            </div>
          </div>
        </div>
      </header>

      <form className={styles.pageForm} onSubmit={event => { void handleSubmit(event) }}>
        <div className={styles.identitySplit}>
          <div className={styles.createMainCol}>
            {agentModeEnabled && !brief && !role && <div className="agent-action-row">
              {(['writer', 'reviewer', 'researcher'] as const).map(key =>
                <Button type="button" size="sm" variant="secondary" key={key} onClick={() => {
                  setRole(t(`agentMode.${key}`))
                  setBrief(t(`agentMode.${key}Brief`))
                }}>{t(`agentMode.${key}`)}</Button>)}
            </div>}
            <div className={styles.fieldRowIdentity}>
              <TextField
                label={t('oxeAgents.identity.nameLabel')}
                value={name}
                onChange={event => setName(event.currentTarget.value)}
                placeholder={t('oxeAgents.identity.namePlaceholder')}
                autoFocus
              />
              <TextField
                label={t('oxeAgents.identity.roleLabel')}
                value={role}
                onChange={event => setRole(event.currentTarget.value)}
                placeholder={t('oxeAgents.identity.rolePlaceholder')}
              />
            </div>

            <div className={`${styles.briefArea} ${styles.createBriefArea}`}>
              <div className={styles.fieldGroup}>
                <div className={styles.labelRow}>
                  <label htmlFor={briefInputId} className={styles.fieldLabel}>{t('oxeAgents.identity.briefLabel')}</label>
                  <InfoHint content={t('oxeAgents.identity.briefHint')} />
                </div>
                <TextArea
                  id={briefInputId}
                  rows={10}
                  value={brief}
                  onChange={event => setBrief(event.currentTarget.value)}
                  placeholder={t('oxeAgents.identity.briefPlaceholder')}
                />
              </div>
            </div>
          </div>

          <aside className={styles.identityMetaCol}>
            <div className={styles.compactSegmentField}>
              <SectionLabel as="span">{t('oxeAgents.execution.engineLabel')}</SectionLabel>
              <SegmentedControl
                className={styles.fitSegment}
                label={t('oxeAgents.execution.engineLabel')}
                value={provider}
                options={PROVIDER_OPTIONS}
                onChange={value => { setProvider(value); setModel(''); setModels([]) }}
              />
              {agentModeEnabled && <Select label={t('config.selectModel')} value={model}
                options={[{ label: t('agentMode.default'), value: '' }, ...models]}
                onChange={event => setModel(event.target.value)}/>}
            </div>

            <div className={styles.compactSegmentField}>
              <SectionLabel as="span">{t('oxeAgents.execution.scopeCard')}</SectionLabel>
              <SegmentedControl
                className={styles.fitSegment}
                label={t('oxeAgents.execution.scopeCard')}
                value={workspaceScope}
                options={[
                  { value: 'active' as OxeAgentWorkspaceScope, label: t('oxeAgents.execution.scopeActiveTitle') },
                  { value: 'personal' as OxeAgentWorkspaceScope, label: t('oxeAgents.sidebar.scopePersonalShort') }
                ]}
                onChange={setWorkspaceScope}
              />
            </div>

            <div className={styles.pickerBox}>
              <MascotFacePicker value={face} onChange={setFace} agentName={name} locale={locale} compact />
            </div>
          </aside>
        </div>

        <div className={styles.formFooter}>
          <div className={styles.footerRight}>
            {onCancel && (
              <Button variant="ghost" size="sm" disabled={submitting} onClick={onCancel}>
                {t('common.cancel')}
              </Button>
            )}
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={submitting}
              disabled={!name.trim()}
            >
              {t('oxeAgents.canvas.createSubmit')}
            </Button>
          </div>
        </div>
      </form>
    </div>
  )
}
