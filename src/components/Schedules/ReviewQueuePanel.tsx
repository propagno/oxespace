import { Suspense, useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import { CheckCircle2, FileCode2, GitMerge, GitPullRequest, MessageSquare, ShieldCheck, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ReviewQueueItem, ReviewRunDiff } from '../../../shared/schedule'
import { chunk, lazyFrom } from '../../lib/chunk'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { Badge, EmptyState, LoadingState, Notice, type Intent } from '../../ui/Display'
import { cx } from '../../ui/cx'
import { toast } from '../../ui/Toast'
import { formatDateTime } from '../../utils/formatTime'
import styles from './ReviewQueuePanel.module.css'

const MonacoDiff = lazyFrom(chunk(() => import('../Changes/MonacoDiff')), m => m.default)

const WHEN: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }

interface ParsedDiffFile {
  path: string
  original: string
  modified: string
}

function guessLanguage(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() ?? ''
  const map: Record<string, string> = {
    ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript',
    json: 'json', css: 'css', html: 'html', md: 'markdown', py: 'python',
    rs: 'rust', go: 'go', sql: 'sql', yml: 'yaml', yaml: 'yaml', sh: 'shell'
  }
  return map[ext] ?? 'plaintext'
}

/** Parses a unified diff string into per-file original/modified strings suitable for MonacoDiff. */
function parseUnifiedDiff(unifiedDiff: string, paths: string[]): ParsedDiffFile[] {
  if (!unifiedDiff.trim()) return []
  const chunks = unifiedDiff.split(/^diff --git /m).filter(Boolean)
  const files: ParsedDiffFile[] = []

  for (const chunkText of chunks) {
    const lines = chunkText.split(/\r?\n/)
    let path = ''
    for (const line of lines) {
      if (line.startsWith('+++ b/')) { path = line.slice(6).trim(); break }
      if (line.startsWith('--- a/') && !path) path = line.slice(6).trim()
    }
    if (!path) {
      const headerMatch = /^a\/(.+?)\s+b\/(.+)$/.exec(lines[0] ?? '')
      path = headerMatch?.[2] ?? 'changes.diff'
    }
    const orig: string[] = []
    const mod: string[] = []
    let inHunk = false
    for (const line of lines) {
      if (line.startsWith('@@')) { inHunk = true; continue }
      if (!inHunk) continue
      if (line.startsWith('+')) {
        mod.push(line.slice(1))
      } else if (line.startsWith('-')) {
        orig.push(line.slice(1))
      } else if (line.startsWith(' ')) {
        orig.push(line.slice(1))
        mod.push(line.slice(1))
      } else if (line.startsWith('\\')) {
        continue
      }
    }
    files.push({ path: paths[files.length] ?? path, original: orig.join('\n'), modified: mod.join('\n') })
  }

  if (files.length === 0) {
    return [{ path: 'changes.diff', original: '', modified: unifiedDiff }]
  }
  return files
}

type EvidenceState = 'passed' | 'failed' | 'pending'

function parseVerificationEvidence(summaryMd: string | null, outcome?: string): Record<'typecheck' | 'tests' | 'lint', EvidenceState> {
  const text = (summaryMd ?? '').toLowerCase()
  const detect = (pattern: RegExp): EvidenceState => {
    if (!pattern.test(text)) return outcome === 'succeeded' ? 'passed' : 'pending'
    const lines = text.split(/\r?\n/).filter(l => pattern.test(l))
    if (lines.some(l => /(fail|error|✗|×|broken)/i.test(l))) return 'failed'
    if (lines.some(l => /(pass|ok|green|✓|✔|0 error|0 warning|clean|sucesso)/i.test(l))) return 'passed'
    return outcome === 'succeeded' ? 'passed' : 'pending'
  }
  return {
    typecheck: detect(/typecheck|tsc\b/),
    tests: detect(/\btests?\b|vitest|jest|playwright/),
    lint: detect(/\blint\b|eslint/)
  }
}

const EVIDENCE_INTENT: Record<EvidenceState, Intent> = {
  passed: 'success',
  failed: 'danger',
  pending: 'neutral'
}

export interface ReviewQueuePanelProps {
  items: ReviewQueueItem[]
  loading: boolean
  onRefresh: () => Promise<void>
  onOpenThread: (threadId: string) => void
  onClose: () => void
}

export function ReviewQueuePanel({ items, loading, onRefresh, onOpenThread, onClose }: ReviewQueuePanelProps): ReactElement {
  const { t } = useTranslation('thread')
  const [selectedId, setSelectedId] = useState<string | null>(items[0]?.run.id ?? null)
  const [diff, setDiff] = useState<ReviewRunDiff | null>(null)
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null)
  const [diffLoading, setDiffLoading] = useState(false)
  const [busyAction, setBusyAction] = useState<'pr' | 'apply' | 'discard' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState<ReviewQueueItem | null>(null)

  const selected = useMemo(
    () => items.find((item) => item.run.id === selectedId) ?? items[0] ?? null,
    [items, selectedId]
  )

  useEffect(() => {
    if (!selected) {
      setDiff(null)
      setSelectedFilePath(null)
      return
    }
    if (selectedId !== selected.run.id) setSelectedId(selected.run.id)
    const fetchDiff = window.oxe?.schedules?.reviewDiff
    if (!fetchDiff) return
    let active = true
    setDiff(null)
    setDiffLoading(true)
    setError(null)
    void fetchDiff(selected.run.id)
      .then((answer) => {
        if (!active) return
        if (answer.ok) setDiff(answer.value)
        else setError(t(`schedules.refusal.${answer.refusal}`, { defaultValue: t('schedules.refusal.other', { code: answer.refusal }) }))
      })
      .catch((cause) => {
        if (active) setError(cause instanceof Error ? cause.message : String(cause))
      })
      .finally(() => {
        if (active) setDiffLoading(false)
      })
    return () => { active = false }
  }, [selected, selectedId, t])

  const parsedFiles = useMemo(
    () => (diff?.unifiedDiff ? parseUnifiedDiff(diff.unifiedDiff, diff.files.map(file => file.path)) : []),
    [diff]
  )

  const activeDiffFile = useMemo(
    () => parsedFiles.find(file => file.path === selectedFilePath) ?? parsedFiles[0] ?? null,
    [parsedFiles, selectedFilePath]
  )

  const refusalMessage = useCallback(
    (code: string) => t(`schedules.refusal.${code}`, { defaultValue: t('schedules.refusal.other', { code }) }),
    [t]
  )

  const unavailable = diffLoading || !diff || diff.runId !== selected?.run.id || !diff.reviewKey || parsedFiles.length !== diff.filesChanged
  const handleCreatePr = async (): Promise<void> => {
    if (unavailable || !diff?.reviewKey || !selected || !window.oxe?.schedules?.createPrFromRun) return
    setBusyAction('pr')
    setError(null)
    try {
      const answer = await window.oxe.schedules.createPrFromRun(selected.run.id, diff.reviewKey)
      if (answer.ok) {
        toast({ intent: 'success', title: t('schedules.review.prCreated', { name: selected.scheduleName }) })
        await onRefresh()
      } else {
        setError(refusalMessage(answer.refusal))
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusyAction(null)
    }
  }

  const handleApply = async (): Promise<void> => {
    if (unavailable || !diff?.reviewKey || !selected || !window.oxe?.schedules?.applyRunToCheckout) return
    setBusyAction('apply')
    setError(null)
    try {
      const answer = await window.oxe.schedules.applyRunToCheckout(selected.run.id, diff.reviewKey)
      if (answer.ok) {
        toast({ intent: 'success', title: t('schedules.review.applied', { name: selected.scheduleName }) })
        await onRefresh()
      } else {
        setError(refusalMessage(answer.refusal))
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusyAction(null)
    }
  }

  const handleDiscard = async (): Promise<void> => {
    if (!confirmDiscard || !window.oxe?.schedules?.discardRun) return
    setBusyAction('discard')
    setError(null)
    try {
      const answer = await window.oxe.schedules.discardRun(confirmDiscard.run.id)
      if (answer.ok) {
        toast({ title: t('schedules.review.discarded', { name: confirmDiscard.scheduleName }) })
        setConfirmDiscard(null)
        await onRefresh()
      } else {
        setError(refusalMessage(answer.refusal))
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusyAction(null)
    }
  }

  if (loading && items.length === 0) return <LoadingState />
  if (items.length === 0) {
    return (
      <EmptyState icon={<CheckCircle2 size={20} />} title={t('schedules.review.emptyTitle')}>
        {t('schedules.review.emptyDetail')}
      </EmptyState>
    )
  }

  const additions = diff?.additions ?? selected?.run.additions ?? 0
  const deletions = diff?.deletions ?? selected?.run.deletions ?? 0
  const filesChanged = diff?.filesChanged ?? selected?.run.filesChanged ?? 0
  const summary = diff?.summaryMd ?? selected?.run.summaryMd ?? null
  const evidence = parseVerificationEvidence(summary, selected?.run.outcome)

  return (
    <div className={styles.split} data-testid="review-queue-panel">
      <ul className={styles.listCol} data-testid="review-queue-list" aria-label={t('schedules.tabs.reviewQueue')}>
        {items.map((item) => {
          const isSelected = selected?.run.id === item.run.id
          return (
            <li key={item.run.id}>
              <Button
                variant="ghost"
                size="sm"
                aria-pressed={isSelected}
                className={cx(styles.runButton, isSelected && styles.runSelected)}
                onClick={() => { setSelectedId(item.run.id); setSelectedFilePath(null) }}
              >
                <span className={styles.runCard}>
                  <span className={styles.runTitle}>{item.scheduleName}</span>
                  <span className={styles.runMeta}>
                    <span className={styles.statAdd}>+{item.run.additions ?? 0}</span>
                    <span className={styles.statDel}>-{item.run.deletions ?? 0}</span>
                    <span>{t('schedules.review.filesCount', { count: item.run.filesChanged ?? 0 })}</span>
                    <span>{formatDateTime(item.run.finishedAt ?? item.run.at, WHEN)}</span>
                  </span>
                </span>
              </Button>
            </li>
          )
        })}
      </ul>

      {selected && (
        <div className={styles.detailCol} data-testid="review-queue-detail">
          <div className={styles.detailHeader}>
            <div className={styles.detailTitleRow}>
              <h3 className={styles.detailTitle}>{selected.scheduleName}</h3>
              {selected.run.branchName && <code className={styles.branchCode}>{selected.run.branchName}</code>}
              <Badge intent="info">
                <span className={styles.statAdd}>+{additions}</span> / <span className={styles.statDel}>-{deletions}</span>
              </Badge>
              <Badge>{t('schedules.review.filesCount', { count: filesChanged })}</Badge>
            </div>

            <div className={styles.evidenceRow} role="group" aria-label={t('schedules.review.evidence.label')} data-testid="review-evidence-bar">
              <span className={styles.evidenceLabel}>
                <ShieldCheck size={13} aria-hidden="true" />
                {t('schedules.review.evidence.label')}
              </span>
              {(['typecheck', 'tests', 'lint'] as const).map(key => (
                <Badge key={key} intent={EVIDENCE_INTENT[evidence[key]]} data-evidence-check={key} data-evidence-state={evidence[key]}>
                  {t(`schedules.review.evidence.${key}`)}: {t(`schedules.review.evidence.${evidence[key]}`)}
                </Badge>
              ))}
            </div>

            <div className={styles.actionsRow}>
              {selected.run.worktreePath && (
                <>
                  <Button variant="primary" size="sm" disabled={busyAction !== null || unavailable} onClick={() => void handleCreatePr()}>
                    <GitPullRequest size={14} aria-hidden="true" />
                    {t('schedules.review.approve')}
                  </Button>
                  <Button variant="secondary" size="sm" disabled={busyAction !== null || unavailable} onClick={() => void handleApply()}>
                    <GitMerge size={14} aria-hidden="true" />
                    {t('schedules.review.apply')}
                  </Button>
                </>
              )}
              {selected.run.threadId && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busyAction !== null}
                  onClick={() => {
                    onOpenThread(selected.run.threadId!)
                    onClose()
                  }}
                >
                  <MessageSquare size={14} aria-hidden="true" />
                  {t('schedules.openConversation')}
                </Button>
              )}
              <Button variant="danger" size="sm" disabled={busyAction !== null} onClick={() => setConfirmDiscard(selected)}>
                <Trash2 size={14} aria-hidden="true" />
                {t('schedules.review.discard')}
              </Button>
            </div>
          </div>

          {error && <Notice intent="danger">{error}</Notice>}
          {diff && (!diff.reviewKey || parsedFiles.length !== diff.filesChanged) && <Notice intent="warning">{t('schedules.refusal.incompleteReview')}</Notice>}
          {summary && <p className={styles.summaryBox}>{summary}</p>}

          {diffLoading ? (
            <LoadingState />
          ) : (
            <>
              {diff && diff.files.length > 0 && (
                <ul className={styles.filesList} aria-label={t('schedules.review.changedFiles')}>
                  {diff.files.map((file) => {
                    const isFileSelected = activeDiffFile?.path === file.path
                    return (
                      <li key={file.path}>
                        <Button
                          variant="ghost"
                          size="sm"
                          className={cx(styles.fileRow, isFileSelected && styles.fileRowSelected)}
                          aria-pressed={isFileSelected}
                          onClick={() => setSelectedFilePath(file.path)}
                        >
                          <span className={styles.filePath}>
                            <FileCode2 size={12} aria-hidden="true" />
                            <span>{file.path}</span>
                          </span>
                          <span>
                            <span className={styles.statAdd}>+{file.additions}</span>{' '}
                            <span className={styles.statDel}>-{file.deletions}</span>
                          </span>
                        </Button>
                      </li>
                    )
                  })}
                </ul>
              )}
              {activeDiffFile ? (
                <div className={styles.monacoHost} data-testid="review-queue-diff">
                  <Suspense fallback={<LoadingState label={t('schedules.review.loadingDiff')} />}>
                    <MonacoDiff
                      path={activeDiffFile.path}
                      original={activeDiffFile.original}
                      modified={activeDiffFile.modified}
                      language={guessLanguage(activeDiffFile.path)}
                    />
                  </Suspense>
                </div>
              ) : (
                <Notice intent="info">{t('schedules.review.noDiff')}</Notice>
              )}
            </>
          )}
        </div>
      )}

      {confirmDiscard && (
        <ConfirmDialog
          testId="review-confirm-discard"
          danger
          title={t('schedules.review.discardTitle', { name: confirmDiscard.scheduleName })}
          description={t('schedules.review.discardDetail')}
          confirmLabel={t('schedules.review.discardConfirm')}
          busy={busyAction === 'discard'}
          onConfirm={() => void handleDiscard()}
          onCancel={() => setConfirmDiscard(null)}
        />
      )}
    </div>
  )
}
