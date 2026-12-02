import { FolderOpen } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { DelegationSnapshot } from '../../../shared/types/delegation'
import { normalizeWorkspaceRoot, rootPathKey } from '../../../shared/utils/path'
import { useThreadStore } from '../../store/thread.store'
import { useWorkspaceStore } from '../../store/workspace.store'
import { Badge, Button, Checkbox, EmptyState, Notice, SectionLabel, Select, TextField } from '../../ui'
import { formatDate } from '../../utils/formatTime'
import { errorText, humanizeError } from '../../utils/humanizeError'
import styles from './DelegationScopeSettings.module.css'

export interface DelegationScopeSettingsProps {
  scopeId: string
  currentRootPath?: string
  currentName?: string
  unavailable?: boolean
  onChanged?: () => void
  onDirectoryMissing?: () => void
}

interface KnownRepository {
  rootPath: string
  name: string
  label: string
}

function platformForPath(value: string): string {
  if (/^[a-zA-Z]:/.test(value)) return 'win32'
  if (typeof window !== 'undefined' && window.oxe?.app?.platform) return window.oxe.app.platform
  if (typeof navigator !== 'undefined' && /Win|Mac/i.test(navigator.platform)) return 'win32'
  return 'linux'
}

function normalizedKey(rootPath: string): string {
  const cleaned = normalizeWorkspaceRoot(rootPath)
  return rootPathKey(cleaned, platformForPath(cleaned))
}

export function DelegationScopeSettings({
  scopeId,
  currentRootPath,
  currentName,
  unavailable = false,
  onChanged,
  onDirectoryMissing
}: DelegationScopeSettingsProps): ReactElement {
  const { t, i18n } = useTranslation('code')
  const isPt = i18n.language === 'pt-BR'
  const tFallback = (key: string, en: string, pt: string): string =>
    (t as unknown as (k: string, opts: { defaultValue: string }) => string)(key, { defaultValue: isPt ? pt : en })

  const workspaces = useWorkspaceStore(state => state.workspaces)
  const projects = useThreadStore(state => state.projects)

  const [snapshot, setSnapshot] = useState<DelegationSnapshot | null>(null)
  const [targetPath, setTargetPath] = useState('')
  const [allowEvidence, setAllowEvidence] = useState(false)
  const [consent, setConsent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [picking, setPicking] = useState(false)
  const [error, setError] = useState('')

  const pickerId = useId()
  const pathInputId = useId()

  const refresh = useCallback(async (isActive?: () => boolean): Promise<void> => {
    const api = window.oxe?.delegation
    if (unavailable || !api) {
      if (!isActive || isActive()) setSnapshot(null)
      return
    }
    try {
      const value = await api.status(scopeId)
      if (!isActive || isActive()) setSnapshot(value)
    } catch (cause) {
      if (isActive && !isActive()) return
      if (errorText(cause).includes('ENOENT')) {
        setSnapshot(null)
        onDirectoryMissing?.()
      } else {
        setError(humanizeError(cause, t('delegation.failed')))
      }
    }
  }, [onDirectoryMissing, scopeId, t, unavailable])

  useEffect(() => {
    let active = true
    setError('')
    void refresh(() => active)
    const off = window.oxe?.delegation?.onChanged?.(event => {
      if (event.workspaceId === scopeId) void refresh(() => active)
    })
    return () => {
      active = false
      off?.()
    }
  }, [refresh, scopeId])

  const knownRepositories = useMemo<KnownRepository[]>(() => {
    const seen = new Set<string>()
    if (currentRootPath?.trim()) seen.add(normalizedKey(currentRootPath))
    const list: KnownRepository[] = []
    const addCandidate = (rootPath: string | undefined, name: string | undefined): void => {
      const trimmed = rootPath?.trim()
      if (!trimmed) return
      const key = normalizedKey(trimmed)
      if (seen.has(key)) return
      seen.add(key)
      const displayName = name?.trim() || trimmed
      list.push({
        rootPath: trimmed,
        name: displayName,
        label: displayName === trimmed ? trimmed : `${displayName} — ${trimmed}`
      })
    }
    for (const ws of workspaces) addCandidate(ws.rootPath, ws.name)
    for (const project of projects) {
      if (project.hidden) continue
      addCandidate(project.contexts?.[0]?.rootPath, project.displayName)
    }
    return list
  }, [currentRootPath, projects, workspaces])

  const selectedKnownPath = useMemo(() => {
    const trimmed = targetPath.trim()
    if (!trimmed) return ''
    const key = normalizedKey(trimmed)
    return knownRepositories.find(item => normalizedKey(item.rootPath) === key)?.rootPath ?? ''
  }, [knownRepositories, targetPath])

  const apply = async (action: () => Promise<void>): Promise<void> => {
    const api = window.oxe?.delegation
    if (!api) return
    setBusy(true)
    setError('')
    try {
      await action()
      const next = await api.status(scopeId)
      setSnapshot(next)
      onChanged?.()
    } catch (cause) {
      setError(humanizeError(cause, t('delegation.failed')))
    } finally {
      setBusy(false)
    }
  }

  const handlePickFolder = async (): Promise<void> => {
    const pickFolder = window.oxe?.workspace?.pickFolder
    if (!pickFolder) return
    setPicking(true)
    setError('')
    try {
      const picked = await pickFolder()
      if (picked && picked.trim()) {
        setTargetPath(picked.trim())
        setConsent(false)
      }
    } catch (cause) {
      setError(humanizeError(cause, t('delegation.failed')))
    } finally {
      setPicking(false)
    }
  }

  const targets = snapshot?.targets ?? []
  const delegationEnabled = snapshot?.enabled ?? false
  const activationLabel = tFallback('delegation.activationLabel', 'Delegation status', 'Ativação e permissões')
  const pickProjectLabel = tFallback('delegation.pickProject', 'Pick an open project…', 'Escolher projeto aberto…')
  const pickFolderLabel = tFallback('delegation.browseFolder', 'Browse folder…', 'Escolher pasta…')
  const evidenceOnLabel = tFallback('delegation.evidenceBadgeOn', 'Committed evidence', 'Evidências commitadas')
  const evidenceOffLabel = tFallback('delegation.evidenceBadgeOff', 'Handoff only', 'Somente handoff')
  const noTargetsLabel = tFallback('delegation.noTargets', 'No authorized destinations yet.', 'Nenhum destino autorizado ainda.')
  const canPickFolder = typeof window !== 'undefined' && typeof window.oxe?.workspace?.pickFolder === 'function'
  const canAuthorize = Boolean(snapshot) && !busy && !unavailable && Boolean(targetPath.trim()) && consent

  return (
    <div className={styles.root} data-delegation-scope={scopeId} data-project-name={currentName}>
      <section className={styles.card}>
        <div className={styles.header}>
          <SectionLabel as="h4">{activationLabel}</SectionLabel>
          <p className={styles.hint}>{t('delegation.intro')}</p>
        </div>
        <Checkbox
          checked={delegationEnabled}
          disabled={!snapshot || busy || unavailable}
          onChange={event => void apply(() => window.oxe.delegation.configure(scopeId, event.target.checked))}
          label={t('delegation.allow')}
        />
        <p className={styles.hint}>{t('delegation.privacy')}</p>
      </section>

      <section
        className={delegationEnabled ? styles.card : `${styles.card} ${styles.cardDimmed}`}
        data-delegation-enabled={String(delegationEnabled)}
      >
        <div className={styles.header}>
          <SectionLabel as="h4">{t('delegation.destinations')}</SectionLabel>
          <p className={styles.hint}>{t('delegation.destinationsIntro')}</p>
        </div>

        <div className={styles.fieldGroup}>
          <Select
            id={pickerId}
            aria-label={pickProjectLabel}
            value={selectedKnownPath}
            disabled={!snapshot || busy || unavailable || knownRepositories.length === 0}
            onChange={event => {
              const next = event.target.value
              if (next) {
                setTargetPath(next)
                setConsent(false)
                setError('')
              }
            }}
          >
            <option value="">{pickProjectLabel}</option>
            {knownRepositories.map(repo => (
              <option key={repo.rootPath} value={repo.rootPath}>
                {repo.label}
              </option>
            ))}
          </Select>
        </div>

        <div className={styles.fieldGroup}>
          <label className={styles.fieldLabel} htmlFor={pathInputId}>
            {t('delegation.path')}
          </label>
          <div className={styles.pathRow}>
            <TextField
              id={pathInputId}
              mono
              value={targetPath}
              disabled={!snapshot || busy || unavailable}
              onChange={event => {
                setTargetPath(event.target.value)
                setConsent(false)
              }}
              placeholder={t('delegation.pathPlaceholder')}
            />
            <Button
              variant="secondary"
              size="sm"
              icon={<FolderOpen size={14} aria-hidden="true" />}
              disabled={!snapshot || busy || picking || unavailable || !canPickFolder}
              loading={picking}
              onClick={() => void handlePickFolder()}
            >
              {pickFolderLabel}
            </Button>
          </div>
        </div>

        <div className={styles.checks}>
          <Checkbox
            checked={allowEvidence}
            disabled={!snapshot || busy || unavailable}
            onChange={event => {
              setAllowEvidence(event.target.checked)
              setConsent(false)
            }}
            label={t('delegation.evidence')}
          />
          <Checkbox
            checked={consent}
            disabled={!snapshot || busy || unavailable}
            onChange={event => setConsent(event.target.checked)}
            label={allowEvidence ? t('delegation.consentEvidence') : t('delegation.consent')}
          />
        </div>

        <p className={styles.hint}>{t('delegation.analysis')}</p>

        <div className={styles.actions}>
          <Button
            variant="primary"
            size="sm"
            disabled={!canAuthorize}
            loading={busy}
            onClick={() => void apply(async () => {
              await window.oxe.delegation.configureTarget(scopeId, targetPath.trim(), true, allowEvidence)
              setTargetPath('')
              setAllowEvidence(false)
              setConsent(false)
            })}
          >
            {t('delegation.authorize')}
          </Button>
        </div>

        {error ? <Notice intent="danger">{error}</Notice> : null}

        {targets.length > 0 ? (
          <ul className={styles.targetsList}>
            {targets.map(target => (
              <li key={target.workspaceId} className={styles.targetRow}>
                <div className={styles.targetInfo}>
                  <div className={styles.targetHead}>
                    <strong className={styles.targetName}>{target.name}</strong>
                    <Badge intent={target.allowEvidence ? 'success' : 'neutral'}>
                      {target.allowEvidence ? evidenceOnLabel : evidenceOffLabel}
                    </Badge>
                  </div>
                  <code className={styles.targetPath} title={target.rootPath}>{target.rootPath}</code>
                  <span className={styles.targetMeta}>
                    {t('delegation.expires', { date: formatDate(target.expiresAt) })}
                  </span>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy || unavailable}
                  onClick={() => void apply(() => window.oxe.delegation.configureTarget(scopeId, target.rootPath, false, false))}
                >
                  {t('delegation.revoke')}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState compact title={noTargetsLabel} />
        )}
      </section>
    </div>
  )
}
