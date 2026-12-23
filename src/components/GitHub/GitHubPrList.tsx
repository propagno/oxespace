import type { ReactElement } from 'react'
import { GitPullRequest, Link2, RefreshCw } from 'lucide-react'
import type { GitHubPullRequest, GitHubWorkspaceStatus } from '../../../shared/types/github'
import { i18n } from '../../i18n'
import { openExternalLink } from '../../lib/externalLinks'
import { Button, EmptyState } from '../../ui'

const tc = i18n.getFixedT(null, 'code')

export interface GitHubPrListProps {
  prs: GitHubPullRequest[]
  filter: 'open' | 'closed' | 'all'
  status: GitHubWorkspaceStatus | null
  onChangeFilter: (next: 'open' | 'closed' | 'all') => void
  onSelect: (pr: GitHubPullRequest) => void
  onRefresh: () => void
}

export function GitHubPrList({
  prs,
  filter,
  status,
  onChangeFilter,
  onSelect,
  onRefresh
}: GitHubPrListProps): ReactElement {
  const repoName = status?.repository?.fullName
  const detected = status?.repository?.detected

  return (
    <div className="github-tab-layout">
      <div className="github-tab-scroll">
        <div className="github-tab-header">
          <div className="github-tab-header-title"><span>{tc('github.prs.title')}</span></div>
          <div className="github-tab-header-actions">
            <Button variant="ghost" size="sm" square title={tc('github.refresh')} aria-label={tc('github.refresh')} onClick={onRefresh}>
              <RefreshCw size={14} aria-hidden="true" />
            </Button>
            <Button variant="secondary" size="sm" disabled={!repoName} title={tc('github.prs.newTitle')} onClick={() => repoName && void openExternalLink(`https://github.com/${repoName}/compare`, { source: 'github' })}>
              {tc('github.prs.new')}
            </Button>
          </div>
        </div>
        <div className="github-tab-sep" />

        {repoName ? (
          <div className="github-repo-badge">
            <Link2 size={14} aria-hidden="true" />
            <span>{repoName}</span>
            {detected ? <span className="github-detected">{tc('github.detected')}</span> : null}
          </div>
        ) : null}

        <div className="github-filter-tabs">
          {(['open', 'closed', 'all'] as const).map((f) => (
            <button key={f} type="button" className={`github-filter-tab${filter === f ? ' active' : ''}`} aria-pressed={filter === f} onClick={() => onChangeFilter(f)}>
              {tc(`github.prs.filter.${f}`)}
            </button>
          ))}
        </div>

        <div className="github-list">
          {prs.map((pr) => (
            <button key={pr.number} type="button" className="github-pr-row" onClick={() => onSelect(pr)}>
              <GitPullRequest size={14} className="github-pr-icon" aria-hidden="true" />
              <div className="github-pr-info">
                <strong>#{pr.number} {pr.title}</strong>
                <span>{pr.headRefName ?? '?'} {'→'} {pr.baseRefName ?? 'main'}</span>
              </div>
              <span className="github-pr-author-name">{pr.author ?? ''}</span>
            </button>
          ))}
          {prs.length === 0 ? <EmptyState compact title={tc('github.prs.none')} /> : null}
        </div>
      </div>
    </div>
  )
}
