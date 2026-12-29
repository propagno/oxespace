import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, GitBranch, RefreshCw, Waypoints } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { DelegationBranchIntent, DelegationCreateDraft, DelegationPreflight, DelegationTask } from '../../../shared/types/delegation'
import type { AgentProfile } from '../../../shared/types/agent'
import type { ConversationThread } from '../../../shared/types/thread'
import './DelegationCreateDialog.css'
import { Badge, Button, Checkbox, Dialog, Notice, SegmentedControl, Select, Spinner, TextArea, TextField } from '../../ui'
import { errorText, humanizeError } from '../../utils/humanizeError'
import { formatDate } from '../../utils/formatTime'
import { displayThreadTitle } from '../Threads/threadTitle'

const SUPPORTED_PROVIDERS = ['claude', 'codex', 'antigravity']
const PREFLIGHT_DEBOUNCE_MS = 350

function formatSessionProvider(provider: string): string {
  const lower = provider.trim().toLowerCase()
  if (lower === 'claude') return 'Claude'
  if (lower === 'codex') return 'Codex'
  if (lower === 'antigravity') return 'Antigravity'
  return provider ? provider.charAt(0).toUpperCase() + provider.slice(1) : provider
}

function RequiredLabel({ children }: { children: ReactNode }) {
  return <span className="delegation-required" data-required="true">{children}</span>
}

export function DelegationCreateDialog({ thread, workspaceId: suppliedWorkspaceId, origin: suppliedOrigin, initialDraft, onClose, onCreated }: {
  thread?: ConversationThread
  workspaceId?: string
  origin?: { kind: 'pane' | 'thread'; id: string }
  initialDraft?: DelegationCreateDraft
  onClose(): void
  onCreated?(task: DelegationTask): void
}) {
  const workspaceId = thread?.workspaceId ?? suppliedWorkspaceId ?? initialDraft?.workspaceId ?? ''
  const threadProjectId = thread?.projectId
  const { t } = useTranslation('code')
  const origin = suppliedOrigin ?? initialDraft?.origin ?? { kind: 'thread' as const, id: thread?.id ?? '' }
  const [profileState, setProfileState] = useState<'loading' | 'ready' | 'empty' | 'failed'>('loading')
  const [profileRetry, setProfileRetry] = useState(0)
  const [profiles, setProfiles] = useState<AgentProfile[]>([])
  const [profileId, setProfileId] = useState(initialDraft?.agentProfileId ?? '')
  const [reuse, setReuse] = useState(Boolean(initialDraft?.branchIntent?.reuseExistingWorktree))
  const [fetchBase, setFetchBase] = useState(Boolean(initialDraft?.branchIntent?.fetchBase))
  const requestKey = useRef(`delegate-${crypto.randomUUID()}`)
  const revision = useRef(0)
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const immediatePreview = useRef(false)
  const hasMounted = useRef(false)
  const errorNoticeRef = useRef<HTMLDivElement>(null)
  const checkoutFailedRef = useRef('')
  checkoutFailedRef.current = t('delegate.checkoutFailed')
  const [objective, setObjective] = useState(initialDraft?.objective ?? '')
  const [handoff, setHandoff] = useState(initialDraft?.handoff ?? '')
  const [acceptance, setAcceptance] = useState(initialDraft?.acceptance ?? '')
  const [strategy, setStrategy] = useState<DelegationBranchIntent['strategy']>(initialDraft?.branchIntent?.strategy ?? 'create')
  const [branch, setBranch] = useState(initialDraft?.branchIntent?.name ?? '')
  const [baseRef, setBaseRef] = useState(initialDraft?.branchIntent?.baseRef ?? '')
  const [remote, setRemote] = useState(initialDraft?.branchIntent?.remote ?? '')
  const [reference, setReference] = useState(initialDraft?.branchIntent?.reference ?? '')
  const [template, setTemplate] = useState(() => {
    if (initialDraft?.branchIntent?.template) return initialDraft.branchIntent.template
    try { return localStorage.getItem(`oxe.delegation.template.${workspaceId}`) || 'oxe/{slug}-{shortId}' } catch { return 'oxe/{slug}-{shortId}' }
  })
  const [mode, setMode] = useState<'analysis' | 'isolated-change'>(initialDraft?.mode ?? 'isolated-change')
  const [surface, setSurface] = useState<'thread' | 'terminal'>(initialDraft?.surface ?? 'thread')
  const [evidence, setEvidence] = useState(initialDraft?.evidenceFiles?.join('\n') ?? '')
  const [sessions, setSessions] = useState<ConversationThread[]>([])
  const [sourceThreadIds, setSourceThreadIds] = useState<string[]>(
    initialDraft?.sourceThreadIds ? [...initialDraft.sourceThreadIds] : (origin.kind === 'thread' && origin.id ? [origin.id] : [])
  )
  const [sessionsLoading, setSessionsLoading] = useState(true)
  const [sourcesExpanded, setSourcesExpanded] = useState(false)
  const sourcesToggledByUser = useRef(false)
  const [evidenceExpanded, setEvidenceExpanded] = useState(Boolean(initialDraft?.evidenceFiles?.length))
  const [destinations, setDestinations] = useState<Array<{ workspaceId: string; name: string }>>([])
  const [originEnabled, setOriginEnabled] = useState<boolean | null>(null)
  const [targetId, setTargetId] = useState(initialDraft?.targetWorkspaceId || workspaceId)
  const [preview, setPreview] = useState<DelegationPreflight | null>(null)
  const [error, setError] = useState('')
  const [rawError, setRawError] = useState('')
  const [previewing, setPreviewing] = useState(false)
  const [enabling, setEnabling] = useState(false)
  const [creating, setCreating] = useState(false)

  const clearDebounce = useCallback(() => {
    if (debounceTimer.current !== null) {
      clearTimeout(debounceTimer.current)
      debounceTimer.current = null
    }
  }, [])

  useEffect(() => {
    let active = true
    void window.oxe.agent.list().then(all => {
      if (!active) return
      const supported = all.filter(profile => SUPPORTED_PROVIDERS.includes(profile.parentProvider ?? profile.provider))
      setProfiles(supported)
      setProfileState(supported.length ? 'ready' : 'empty')
      const explicitProfile = initialDraft?.agentProfileId
        ? supported.find(profile => profile.agentProfileId === initialDraft.agentProfileId)?.agentProfileId
        : undefined
      const providerProfile = initialDraft?.provider
        ? supported.find(profile => (profile.parentProvider ?? profile.provider) === initialDraft.provider)?.agentProfileId
        : undefined
      setProfileId(
        explicitProfile
          ?? providerProfile
          ?? supported.find(profile => profile.provider === thread?.provider)?.agentProfileId
          ?? supported[0]?.agentProfileId
          ?? ''
      )
    }).catch(() => {
      if (active) {
        setProfiles([])
        setProfileId('')
        setProfileState('failed')
      }
    })
    return () => { active = false; revision.current++ }
  }, [profileRetry, thread?.provider, initialDraft?.agentProfileId, initialDraft?.provider])

  useEffect(() => {
    let active = true
    void window.oxe.delegation.status(workspaceId).then(snapshot => {
      if (!active) return
      setDestinations(snapshot.targets ?? [])
      setOriginEnabled(typeof snapshot.enabled === 'boolean' ? snapshot.enabled : null)
    }).catch(cause => {
      if (active) {
        setRawError(errorText(cause))
        setError(humanizeError(cause))
      }
    })
    return () => { active = false }
  }, [workspaceId])

  useEffect(() => {
    let active = true
    sourcesToggledByUser.current = false
    setSourcesExpanded(false)
    const threadApi = window.oxe.thread
    if (!threadApi) { setSessionsLoading(false); return }
    setSessionsLoading(true)
    void threadApi.list().then(async allSessions => {
      if (!active) return
      const list = allSessions
        .filter(item => threadProjectId ? item.projectId === threadProjectId : item.workspaceId === workspaceId)
        .filter(item => !item.archived)
        .sort((a, b) => b.updatedAt - a.updatedAt)
      setSessions(list)
      if (!sourcesToggledByUser.current && list.length > 0) setSourcesExpanded(true)
    }).catch(cause => {
      if (active) {
        setRawError(errorText(cause))
        setError(t('delegate.loadFailed', { error: humanizeError(cause) }))
      }
    }).finally(() => { if (active) setSessionsLoading(false) })
    return () => { active = false }
  }, [workspaceId, threadProjectId, t])

  const intent = useMemo<DelegationBranchIntent>(() => strategy === 'generated'
    ? { strategy, reference: reference.trim() || undefined, template: template.trim() || undefined, baseRef: baseRef.trim() || undefined, remote: remote.trim() || undefined, fetchBase }
    : { strategy, name: branch || undefined, baseRef: baseRef.trim() || undefined, remote: remote.trim() || undefined, reuseExistingWorktree: reuse, fetchBase }, [strategy, reference, template, branch, baseRef, remote, reuse, fetchBase])

  const hasObjective = Boolean(objective.trim())
  const hasHandoff = Boolean(handoff.trim())
  const hasAcceptance = Boolean(acceptance.trim())
  const hasBranch = strategy === 'generated' || Boolean(branch.trim())

  const runPreview = useCallback(async (nextTargetId: string, nextObjective: string, nextIntent: DelegationBranchIntent) => {
    clearDebounce()
    const current = ++revision.current
    setPreviewing(true)
    setError('')
    setRawError('')
    try {
      const result = await window.oxe.delegation.preview(nextTargetId, nextObjective, nextIntent)
      if (current !== revision.current) return
      setPreview(result)
      if (nextIntent.strategy === 'generated') {
        try { localStorage.setItem(`oxe.delegation.template.${workspaceId}`, nextIntent.template ?? '') } catch { /* Preferences are optional. */ }
      }
    } catch (cause) {
      if (current !== revision.current) return
      setPreview(null)
      setRawError(errorText(cause))
      setError(humanizeError(cause, checkoutFailedRef.current))
    } finally {
      if (current === revision.current) setPreviewing(false)
    }
  }, [clearDebounce, workspaceId])

  useEffect(() => {
    if (!hasMounted.current) {
      hasMounted.current = true
      if (initialDraft && hasObjective && hasBranch && targetId) {
        void runPreview(targetId, objective, intent)
      }
      return
    }
    revision.current++
    clearDebounce()
    setPreview(null)
    setError('')
    setRawError('')
    if (!hasObjective || !hasBranch) {
      immediatePreview.current = false
      setPreviewing(false)
      return
    }
    if (immediatePreview.current) {
      immediatePreview.current = false
      void runPreview(targetId, objective, intent)
      return
    }
    debounceTimer.current = setTimeout(() => {
      debounceTimer.current = null
      void runPreview(targetId, objective, intent)
    }, PREFLIGHT_DEBOUNCE_MS)
    return () => {
      clearDebounce()
    }
  }, [intent, objective, targetId, hasObjective, hasBranch, clearDebounce, runPreview])

  useEffect(() => () => {
    clearDebounce()
    revision.current++
  }, [clearDebounce])

  useEffect(() => {
    if (error && typeof errorNoticeRef.current?.scrollIntoView === 'function') {
      errorNoticeRef.current.scrollIntoView({ block: 'nearest' })
    }
  }, [error])

  const inspect = () => runPreview(targetId, objective, intent)

  const targetNeedsOptIn = Boolean(preview && !preview.ready)
  const originNeedsOptIn = Boolean(preview && preview.ready && originEnabled === false && targetId !== workspaceId)
  const needsOptIn = targetNeedsOptIn || originNeedsOptIn
  const unreadyScope = targetNeedsOptIn ? (preview?.targetWorkspaceId || targetId) : workspaceId
  const unreadyProjectName = targetNeedsOptIn
    ? (preview?.targetName || destinations.find(target => target.workspaceId === unreadyScope)?.name || (unreadyScope === workspaceId ? t('delegate.thisProject') : unreadyScope))
    : t('delegate.thisProject')

  const isPrimaryCheckoutError = Boolean(
    error &&
    strategy === 'existing' &&
    (/BRANCH_CHECKED_OUT_AT_PRIMARY|DESTINATION_MUST_BE_ISOLATED/.test(rawError) ||
      /BRANCH_CHECKED_OUT_AT_PRIMARY|DESTINATION_MUST_BE_ISOLATED/.test(error))
  )

  const canQuickFixReuse = Boolean(
    error &&
    strategy === 'existing' &&
    !reuse &&
    !isPrimaryCheckoutError &&
    (/BRANCH_ALREADY_CHECKED_OUT/.test(rawError) || /BRANCH_ALREADY_CHECKED_OUT/.test(error))
  )

  const canQuickFixCreateFromBase = Boolean(isPrimaryCheckoutError && branch.trim())

  const canPreview = !creating && !previewing && !enabling && hasObjective && hasBranch
  const canCreate = profileState === 'ready' && !creating && !previewing && !enabling && Boolean(profileId) && Boolean(preview?.ready) && !originNeedsOptIn && hasHandoff && hasAcceptance

  const previewCue = !hasObjective && !hasBranch
    ? t('delegate.previewRequiresBoth')
    : !hasObjective
      ? t('delegate.previewRequiresObjective')
      : !hasBranch
        ? t('delegate.previewRequiresBranch')
        : null

  const createBlockedHint = creating || enabling
    ? null
    : previewing
      ? t('delegate.checkingPreview')
      : !preview
        ? (!hasObjective || !hasBranch ? t('delegate.createHintFields') : t('delegate.createHintPreview'))
        : needsOptIn
          ? t('delegate.notReady')
          : !hasHandoff || !hasAcceptance
            ? t('delegate.createHintBrief')
            : null

  const enableDelegation = async (scope: string) => {
    setEnabling(true)
    setError('')
    setRawError('')
    try {
      await window.oxe.delegation.configure(scope, true)
      if (scope === workspaceId) {
        setOriginEnabled(true)
      } else if (originEnabled === false) {
        await window.oxe.delegation.configure(workspaceId, true)
        setOriginEnabled(true)
      }
      await runPreview(targetId, objective, intent)
    } catch (cause) {
      setRawError(errorText(cause))
      setError(humanizeError(cause))
    } finally {
      setEnabling(false)
    }
  }

  const reuseWorktreeAndPreview = () => {
    immediatePreview.current = true
    setReuse(true)
  }

  const createBranchFromBase = () => {
    const currentBranch = branch.trim()
    if (!currentBranch) return
    const safeBase = currentBranch.replace(/^oxe\//, '').replace(/[^a-zA-Z0-9._/-]+/g, '-').replace(/^[-/]+|[-/]+$/g, '') || 'work'
    immediatePreview.current = true
    setReuse(false)
    setStrategy('create')
    setBaseRef(currentBranch)
    setBranch(`oxe/${safeBase}-work`)
  }

  const create = async () => {
    if (!preview) return
    clearDebounce()
    setCreating(true); setError(''); setRawError('')
    try {
      const task = await window.oxe.delegation.create(workspaceId, origin, {
        schemaVersion: 2, key: requestKey.current,
        agentProfileId: profileId, objective: objective.trim(), handoff: handoff.trim(), acceptance: acceptance.trim(),
        targetWorkspaceId: targetId, surface, mode, evidenceFiles: evidence.split(/\r?\n/).map(path => path.trim()).filter(Boolean),
        branchIntent: intent, previewId: preview.previewId, sourceThreadIds, includeMemory: false
      })
      onCreated?.(task); onClose()
    } catch (cause) {
      setRawError(errorText(cause))
      setError(humanizeError(cause))
    } finally {
      setCreating(false)
    }
  }

  const strategyOptions = useMemo(() => (['existing', 'create', 'generated'] as const).map(value => ({
    value,
    label: t(`delegate.strategies.${value}`)
  })), [t])

  const previewCardState = previewing
    ? 'checking'
    : error
      ? 'error'
      : preview
        ? (needsOptIn ? 'warning' : 'ready')
        : 'pending'

  const inlineErrorNotice = error ? (
    <div ref={errorNoticeRef}>
      <Notice
        intent="danger"
        className="delegation-preview-error"
        actions={canQuickFixReuse ? (
          <Button size="sm" variant="secondary" disabled={creating || previewing} onClick={reuseWorktreeAndPreview}>
            {t('delegate.reuseWorktreeQuickFix')}
          </Button>
        ) : canQuickFixCreateFromBase ? (
          <Button size="sm" variant="secondary" disabled={creating || previewing} onClick={createBranchFromBase}>
            {t('delegate.createFromBaseQuickFix', { branch: branch.trim() })}
          </Button>
        ) : undefined}
      >
        {error}
      </Notice>
    </div>
  ) : null

  return <Dialog size="xl" title={t('delegate.title')} description={t('delegate.description')} onClose={() => { if (!creating) onClose() }}
    footer={<>
      {createBlockedHint && <span className="delegation-footer-hint" data-align="start">{createBlockedHint}</span>}
      <Button variant="secondary" disabled={creating} onClick={onClose}>{t('ui.cancel', { ns: 'common' })}</Button>
      <Button variant="primary" loading={creating} disabled={!canCreate} onClick={() => void create()}>{t('delegate.create')}</Button>
    </>}>
    <div className="delegation-form-body">
      {profileState !== 'ready' && <div className="delegation-profile-status" role="status">
        <span>{t(`delegate.profiles.${profileState}`)}</span>
        {profileState !== 'loading' && <Button variant="secondary" size="sm" icon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => { setProfileState('loading'); setProfileRetry(value => value + 1) }}>{t('delegate.profiles.retry')}</Button>}
      </div>}
      <div className="delegation-context-row">
        <Select className="delegation-control" label={t('delegate.agent')} value={profileId} disabled={creating || profileState !== 'ready'} onChange={event => setProfileId(event.target.value)}>
          {profileState !== 'ready' && <option value="">{t('delegate.profiles.placeholder')}</option>}
          {profiles.map(profile => <option key={profile.agentProfileId} value={profile.agentProfileId}>{profile.name}</option>)}
        </Select>
        <Select className="delegation-control" label={t('delegate.destination')} value={targetId} disabled={creating} onChange={event => { setTargetId(event.target.value); if (event.target.value.startsWith('thread:')) setSurface('thread') }}>
          <option value={workspaceId}>{t('delegate.thisProject')}</option>
          {destinations.filter(target => target.workspaceId !== workspaceId).map(target => <option key={target.workspaceId} value={target.workspaceId}>{target.name}</option>)}
        </Select>
        <Select className="delegation-control" label={t('delegate.mode')} value={mode} disabled={creating} onChange={event => setMode(event.target.value as typeof mode)}>
          <option value="isolated-change">{t('delegate.modeChange')}</option>
          <option value="analysis">{t('delegate.modeAnalysis')}</option>
        </Select>
        <Select className="delegation-control" label={t('delegate.openIn')} value={surface} disabled={creating} onChange={event => setSurface(event.target.value as typeof surface)}>
          <option value="thread">{t('delegate.surfaceThread')}</option>
          {!targetId.startsWith('thread:') && <option value="terminal">{t('delegate.surfaceTerminal')}</option>}
        </Select>
      </div>

      <nav className="delegation-jumps" aria-label={t('delegate.title')}>
        {(['brief', 'checkout', 'previewTitle'] as const).map((step, index) => <Button key={step} size="sm" variant="ghost" onClick={() => document.getElementById('delegation-step-' + index)?.focus()}>
          {index + 1} · {t(`delegate.${step}`)}
        </Button>)}
      </nav>
      <div className="delegation-columns">
        <section id="delegation-step-0" tabIndex={-1} className="delegation-panel" aria-labelledby="delegation-task-heading">
          <div className="delegation-section-heading">
            <span className="delegation-step-badge" aria-hidden="true">01</span>
            <div>
              <h3 id="delegation-task-heading">{t('delegate.brief')}</h3>
              <p>{t('delegate.briefHint')}</p>
            </div>
          </div>

          <TextArea
            className="delegation-textarea"
            label={<RequiredLabel>{t('delegate.objective')}</RequiredLabel>}
            value={objective}
            maxLength={2000}
            rows={2}
            required
            disabled={creating}
            onChange={event => { setObjective(event.target.value); setPreview(null) }}
            placeholder={t('delegate.objectivePlaceholder')}
          />

          <TextArea
            className="delegation-textarea"
            label={<RequiredLabel>{t('delegate.handoff')}</RequiredLabel>}
            value={handoff}
            maxLength={16000}
            rows={3}
            required
            disabled={creating}
            onChange={event => setHandoff(event.target.value)}
            placeholder={t('delegate.handoffPlaceholder')}
          />

          <TextArea
            className="delegation-textarea"
            label={<RequiredLabel>{t('delegate.acceptance')}</RequiredLabel>}
            value={acceptance}
            maxLength={2000}
            rows={2}
            required
            disabled={creating}
            onChange={event => setAcceptance(event.target.value)}
            placeholder={t('delegate.acceptancePlaceholder')}
          />

          <details className="delegation-disclosure delegation-sources" open={sourcesExpanded} onToggle={event => setSourcesExpanded(event.currentTarget.open)}>
            <summary className="delegation-disclosure-summary" onClick={() => { sourcesToggledByUser.current = true }}>
              {sourcesExpanded
                ? <ChevronDown size={14} className="delegation-disclosure-chevron" aria-hidden="true" />
                : <ChevronRight size={14} className="delegation-disclosure-chevron" aria-hidden="true" />}
              <span className="delegation-disclosure-title">{t('delegate.knowledge')}</span>
              <span className="delegation-disclosure-meta">{t('delegate.knowledgeSummary', { count: sourceThreadIds.length })}</span>
            </summary>
            <div className="delegation-disclosure-body">
              <p className="delegation-disclosure-hint">{t('delegate.knowledgeHint')}</p>
              <div className="delegation-session-list">
                {sessionsLoading ? <p className="delegation-disclosure-hint">{t('delegate.loadingConversations')}</p>
                  : sessions.length ? sessions.map(session => {
                    const checked = sourceThreadIds.includes(session.id)
                    const sessionTitle = displayThreadTitle(session.title) || t('delegate.untitledConversation')
                    return <div key={session.id} className="delegation-session-item" data-checked={checked ? 'true' : undefined}>
                      <Checkbox
                        className="delegation-session-check"
                        checked={checked}
                        disabled={creating || (!checked && sourceThreadIds.length >= 5)}
                        onChange={event => setSourceThreadIds(current => event.target.checked ? [...current, session.id] : current.filter(id => id !== session.id))}
                        label={<span className="delegation-session-meta"><strong>{sessionTitle}</strong><small>{formatSessionProvider(session.provider)} · {formatDate(session.updatedAt)} · {session.rootPath}</small></span>}
                      />
                    </div>
                  }) : <p className="delegation-disclosure-hint">{t('delegate.noConversations')}</p>}
              </div>
            </div>
          </details>

          <details className="delegation-disclosure" open={evidenceExpanded} onToggle={event => setEvidenceExpanded(event.currentTarget.open)}>
            <summary className="delegation-disclosure-summary">
              {evidenceExpanded
                ? <ChevronDown size={14} className="delegation-disclosure-chevron" aria-hidden="true" />
                : <ChevronRight size={14} className="delegation-disclosure-chevron" aria-hidden="true" />}
              <span className="delegation-disclosure-title">{t('delegate.evidence')}</span>
              <span className="delegation-disclosure-meta">{t('delegate.evidenceLimit')}</span>
            </summary>
            <div className="delegation-disclosure-body">
              <TextArea
                className="delegation-textarea"
                label={t('delegate.evidencePaths')}
                hint={t('delegate.evidenceHint')}
                value={evidence}
                rows={2}
                mono
                disabled={creating}
                onChange={event => setEvidence(event.target.value)}
                placeholder="docs/architecture.md"
              />
            </div>
          </details>
        </section>

        <section id="delegation-step-1" tabIndex={-1} className="delegation-panel" aria-labelledby="delegation-checkout-heading">
          <div className="delegation-section-heading">
            <span className="delegation-step-badge" aria-hidden="true">02</span>
            <div>
              <h3 id="delegation-checkout-heading">{t('delegate.checkout')}</h3>
              <p>{t('delegate.checkoutHint')}</p>
            </div>
          </div>

          <div className="delegation-strategy-group">
            <span className="delegation-field-label">{t('delegate.strategy')}</span>
            <SegmentedControl
              className="delegation-strategy-control"
              label={t('delegate.strategy')}
              value={strategy}
              disabled={creating}
              onChange={next => { setStrategy(next); setPreview(null) }}
              options={strategyOptions}
            />
          </div>

          <div className="delegation-branch-fields">
            {strategy === 'generated' ? <>
              <TextField className="delegation-control" label={t('delegate.reference')} value={reference} disabled={creating} onChange={event => { setReference(event.target.value); setPreview(null) }} placeholder="CARD-142" />
              <TextField className="delegation-control" label={t('delegate.template')} hint={t('delegate.templateHint')} value={template} mono disabled={creating} onChange={event => { setTemplate(event.target.value); setPreview(null) }} />
            </> : <TextField
              className="delegation-control"
              label={<RequiredLabel>{t('delegate.exactBranch')}</RequiredLabel>}
              value={branch}
              mono
              required
              disabled={creating}
              onChange={event => { setBranch(event.target.value); setPreview(null) }}
              placeholder="feature/CARD-142-login"
            />}
            {strategy !== 'existing' && (
              <TextField className="delegation-control" label={t('delegate.baseRef')} value={baseRef} mono disabled={creating} onChange={event => { setBaseRef(event.target.value); setPreview(null) }} placeholder={t('delegate.baseRefPlaceholder')} />
            )}
          </div>

          <div className="delegation-options">
            {strategy === 'existing' && (
              <Checkbox checked={reuse} disabled={creating} onChange={event => setReuse(event.target.checked)} label={t('delegate.reuse')} />
            )}
            <Checkbox checked={fetchBase} disabled={creating} onChange={event => setFetchBase(event.target.checked)} label={t('delegate.fetch')} />
            {fetchBase && (
              <TextField className="delegation-control" label={t('delegate.remote')} value={remote} mono disabled={creating} onChange={event => { setRemote(event.target.value); setPreview(null) }} placeholder="origin" />
            )}
          </div>

          <section
            id="delegation-step-2" tabIndex={-1} className="delegation-preview-card"
            data-ready={preview ? String(preview.ready && !originNeedsOptIn) : 'pending'}
            data-state={previewCardState}
            aria-label={t('delegate.previewLabel')}
          >
            {preview ? <>
              <header className="delegation-preview-header">
                <div className="delegation-preview-status" aria-live="polite">
                  {previewing
                    ? <Spinner size="sm" decorative />
                    : !needsOptIn
                      ? <CheckCircle2 size={15} className="delegation-preview-icon-ready" aria-hidden="true" />
                      : <AlertTriangle size={15} className="delegation-preview-icon-warn" aria-hidden="true" />}
                  <strong>{previewing ? t('delegate.checkingPreview') : !needsOptIn ? t('delegate.ready') : t('delegate.notReady')}</strong>
                </div>
                <Button size="sm" variant="secondary" icon={<RefreshCw size={12} aria-hidden="true" />} loading={previewing} disabled={!canPreview} onClick={() => void inspect()}>
                  {t('delegate.preview')}
                </Button>
              </header>
              {inlineErrorNotice}
              <dl className="delegation-preview-meta">
                <div>
                  <dt>{t('delegate.branch')}</dt>
                  <dd><GitBranch size={12} aria-hidden="true" /><code>{preview.checkout.branch}</code></dd>
                </div>
                <div>
                  <dt>{t('delegate.base')}</dt>
                  <dd><code>{preview.checkout.baseRef} · {preview.checkout.baseSha.slice(0, 12)}</code></dd>
                </div>
                <div>
                  <dt>{t('delegate.worktree')}</dt>
                  <dd><code>{preview.checkout.path}</code></dd>
                </div>
              </dl>
              {needsOptIn && (
                <Notice
                  intent="warning"
                  actions={
                    <Button size="sm" variant="secondary" loading={enabling} disabled={creating || previewing || enabling} onClick={() => void enableDelegation(unreadyScope)}>
                      {t('delegate.enableNow')}
                    </Button>
                  }
                >
                  {t('delegate.enableProjectFirst', { project: unreadyProjectName })}
                </Notice>
              )}
            </> : <>
              <header className="delegation-preview-header">
                <div className="delegation-preview-status" aria-live="polite">
                  {previewing
                    ? <Spinner size="sm" decorative />
                    : <Waypoints size={15} className="delegation-preview-icon" aria-hidden="true" />}
                  <strong>{t('delegate.previewTitle')}</strong>
                </div>
                <Badge>{previewing ? t('delegate.checkingPreview') : t('delegate.previewPending')}</Badge>
              </header>
              {inlineErrorNotice}
              {!error && <p className="delegation-preview-hint">{t('delegate.previewEmptyHint')}</p>}
              <div className="delegation-preview-actions">
                <Button variant="secondary" icon={<Waypoints size={14} aria-hidden="true" />} loading={previewing} disabled={!canPreview} onClick={() => void inspect()}>
                  {t('delegate.preview')}
                </Button>
                {previewCue && <span className="delegation-preview-cue">{previewCue}</span>}
              </div>
            </>}
          </section>
        </section>
      </div>
    </div>
  </Dialog>
}
