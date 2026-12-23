import { useState, type ReactElement } from 'react'
import { ArrowLeft, ExternalLink, GitCompareArrows, GitMerge, ShieldCheck } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { GitHubPullRequest } from '../../../shared/types/github'
import { i18n } from '../../i18n'
import { openExternalLink } from '../../lib/externalLinks'
import { openInChanges } from '../../store/changes-request.store'
import { Badge, Button, ConfirmDialog, SegmentedControl, toast } from '../../ui'
import { formatDate } from '../../utils/formatTime'
import { WORKBENCH_PANELS } from '../Workbench/panelCatalog'
import { GitHubReviewComposer, type InlineReviewThread } from './GitHubReviewComposer'

const tc = i18n.getFixedT(null, 'code')

export type MergeStrategy = 'merge' | 'squash' | 'rebase'

export interface GitHubPrDetailProps {
  pr: GitHubPullRequest
  workspaceId: string
  onBack: () => void
}

export function GitHubPrDetail({ pr, workspaceId, onBack }: GitHubPrDetailProps): ReactElement {
  const { t } = useTranslation('thread')
  const [strategy, setStrategy] = useState<MergeStrategy>('squash')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [threads, setThreads] = useState<InlineReviewThread[]>([])

  const isOpen = pr.state.toLowerCase() === 'open'
  const strategyLabel = t(`prTab.assistedMerge.${strategy}`)
  const prNumber = `#${pr.number}`

  const handleConfirmMerge = (): void => {
    setConfirmOpen(false)
    if (pr.url) {
      void openExternalLink(pr.url, { source: 'github' })
    }
    toast({
      intent: 'success',
      title: t('prTab.assistedMerge.dispatched', { strategy: strategyLabel, number: prNumber })
    })
  }

  return (
    <div className="github-tab-layout" data-testid="github-pr-detail">
      <div className="github-tab-scroll">
        <div className="github-detail-header-row">
          <Button variant="ghost" size="sm" square aria-label={tc('github.back')} onClick={onBack}>
            <ArrowLeft size={14} aria-hidden="true" />
          </Button>
          <span className="github-detail-title">#{pr.number} {pr.title}</span>
        </div>
        <div className="github-tab-sep" />
        <div className="github-pr-meta-row">
          <span className={`github-pr-state-badge ${pr.state.toLowerCase()}`}>
            {tc(`github.prs.state.${pr.state.toLowerCase() === 'merged' ? 'merged' : pr.state.toLowerCase() === 'closed' ? 'closed' : 'open'}`)}
          </span>
          <span className="github-pr-branches-text">{pr.headRefName ?? '?'} {'→'} {pr.baseRefName ?? 'main'}</span>
        </div>
        {pr.author ? <div className="github-detail-line">{tc('github.author')} <strong>{pr.author}</strong></div> : null}
        {pr.createdAt ? <div className="github-detail-line">{tc('github.created')} <strong>{formatDate(pr.createdAt)}</strong></div> : null}
        {pr.body ? (
          <div className="github-detail-body-card">
            <pre className="github-detail-body-text">{pr.body}</pre>
          </div>
        ) : null}

        {isOpen && (
          <div className="github-detail-body-card" data-testid="github-assisted-merge-bar">
            <div className="pr-assisted-merge-bar">
              <div className="pr-assisted-merge-head">
                <ShieldCheck size={14} aria-hidden="true" />
                <strong>{t('prTab.assistedMerge.title')}</strong>
                <Badge intent="neutral">{t('prTab.assistedMerge.checksPending')}</Badge>
              </div>
              <div className="pr-assisted-merge-controls">
                <SegmentedControl<MergeStrategy>
                  label={t('prTab.assistedMerge.strategy')}
                  value={strategy}
                  onChange={setStrategy}
                  options={[
                    { value: 'merge', label: t('prTab.assistedMerge.merge') },
                    { value: 'squash', label: t('prTab.assistedMerge.squash') },
                    { value: 'rebase', label: t('prTab.assistedMerge.rebase') }
                  ]}
                />
                <Button size="sm" variant="primary" icon={<GitMerge size={14} aria-hidden="true" />} onClick={() => setConfirmOpen(true)}>
                  {strategyLabel}
                </Button>
              </div>
            </div>
          </div>
        )}

        <div className="github-detail-body-card">
          <strong className="github-changed-files-title">{t('prTab.threads.title')}</strong>
          <GitHubReviewComposer
            threads={threads}
            onReply={(threadId, body) => setThreads(prev => prev.map(item => item.id === threadId ? { ...item, replies: [...item.replies, { id: `${Date.now()}`, author: 'You', body }] } : item))}
            onToggleResolve={threadId => setThreads(prev => prev.map(item => item.id === threadId ? { ...item, resolved: !item.resolved } : item))}
            onAddThread={body => setThreads(prev => [...prev, { id: `t-${Date.now()}`, author: 'You', body, resolved: false, replies: [] }])}
          />
        </div>
      </div>

      <div className="github-detail-footer">
        {pr.headRefName ? (
          <Button
            variant="ghost"
            size="sm"
            data-testid="github-pr-open-in-changes"
            title={tc('github.prs.compareTitle', { base: pr.baseRefName ?? 'main', head: pr.headRefName, panel: WORKBENCH_PANELS.changes.label })}
            onClick={() => openInChanges(workspaceId, { base: pr.baseRefName ?? 'main', head: pr.headRefName ?? undefined })}
          >
            {tc('github.prs.viewIn', { panel: WORKBENCH_PANELS.changes.label })} <GitCompareArrows size={12} aria-hidden="true" />
          </Button>
        ) : null}
        {pr.url ? (
          <Button variant="ghost" size="sm" onClick={() => void openExternalLink(pr.url ?? '', { source: 'github' })}>
            {tc('github.viewOnGitHub')} <ExternalLink size={12} aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      {confirmOpen && (
        <ConfirmDialog
          testId="github-confirm-assisted-merge"
          title={t('prTab.assistedMerge.confirmTitle', { strategy: strategyLabel, number: prNumber })}
          description={t('prTab.assistedMerge.confirmDetail', { strategy: strategyLabel, head: pr.headRefName ?? '?', base: pr.baseRefName ?? 'main' })}
          confirmLabel={t('prTab.assistedMerge.confirmAction', { strategy: strategyLabel })}
          onConfirm={handleConfirmMerge}
          onCancel={() => setConfirmOpen(false)}
        />
      )}
    </div>
  )
}
