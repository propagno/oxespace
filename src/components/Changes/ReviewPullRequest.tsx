import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { CircleCheck, CircleMinus, CircleX, Clock3, GitBranch, GitPullRequest, RefreshCw, Sparkles } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { PullRequestState } from '../../../shared/types/pull-request'
import { isElementVisible } from '../../hooks/useElementVisibility'
import { Badge, Button, IconButton, TextArea, TextField } from '../../ui'
import { Checkbox } from '../../ui/Field'
import { ExternalAnchor } from '../ExternalLinks/ExternalAnchor'
import { parseExternalUrl } from '../../lib/externalLinks'
import { pullRequestTarget } from '../GitHub/pullRequestTarget'
import { checkStateKey, checkTally, prNumberLabel, prStateKey, VOTE_KEY, workItemLabel } from '../Threads/pullRequestModel'

const checkIcons = { pass: CircleCheck, fail: CircleX, skipped: CircleMinus, running: Clock3 }

export interface ReviewContext {
  workspaceId: string
  rootPath: string
  branch: string
  draft?: () => { prTitle: string; prBody: string }
}

type Destination = { identity: string; base: string; ahead: number }
type Readout = { state: PullRequestState; destination?: Destination | null }

async function destination({ workspaceId, rootPath, branch }: ReviewContext): Promise<Destination | null> {
  const input = { workspaceId, rootPath }
  const [local, remote] = await Promise.all([window.oxe.git.getStatus(input), window.oxe.github.getWorkspaceStatus(input)])
  const identity = pullRequestTarget(local, remote)
  if (!identity || local.branch !== branch || !window.oxe.github.createPullRequest) return null
  return { identity, base: remote.repository.defaultBranch ?? '', ahead: local.ahead }
}

async function load(context: ReviewContext): Promise<Readout> {
  const { rootPath, branch } = context
  const state = await window.oxe.pullRequest?.state({ rootPath, branch })
  if (!state) throw Error('Unavailable')
  if (state.provider === 'github' && state.cli === 'ok' && state.pr === null) {
    return { state, destination: await destination(context) }
  }
  return { state }
}

/** Mounted only after an explicit PR request. Never derive a PR from an arbitrary comparison ref. */
export function ReviewPullRequest(context: ReviewContext) {
  const { t } = useTranslation('thread')
  const { t: code } = useTranslation('code')
  const { rootPath, workspaceId, branch, draft } = context
  const [data, setData] = useState<Readout | null>()
  const [revision, setRevision] = useState(0)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [base, setBase] = useState<string>()
  const [asDraft, setDraft] = useState(true)
  const [busy, setBusy] = useState(false)
  const [created, setCreated] = useState(false)
  const [notice, setNotice] = useState('')
  const lock = useRef(false)
  const root = useRef<HTMLDivElement>(null)
  const refresh = useRef<HTMLButtonElement>(null)
  const [collapsed, setCollapsed] = useState<{ checks?: number; reviewers?: number }>({})
  useLayoutEffect(() => {
    if (data !== undefined && !busy && root.current === document.activeElement) {
      refresh.current?.focus({ preventScroll: true })
    }
  }, [busy, data])
  useEffect(() => {
    let active = true
    void load({ rootPath, workspaceId, branch }).then(value => {
      if (active) setData(value)
    }, () => { if (active) setData(null) })
    return () => { active = false }
  }, [rootPath, workspaceId, branch, revision])

  const target = data?.destination
  const into = (base ?? target?.base ?? '').trim()
  const valid = !created && !!target && !target.ahead && !!title.trim() && !!into && into !== branch && !into.startsWith('-')
  async function submit() {
    if (!valid || !target || lock.current) return
    lock.current = true
    setBusy(true)
    setNotice('')
    try {
      const fresh = await load(context)
      if (!root.current || !isElementVisible(root.current)) return
      if (!fresh.destination || fresh.destination.identity !== target.identity ||
        fresh.destination.ahead || fresh.destination.base !== target.base) {
        setData(fresh)
        setNotice(code('git.control.prUnavailable'))
        return
      }
      const result = await window.oxe.github.createPullRequest({ workspaceId, rootPath, body, title: title.trim(), head: branch, base: into, draft: asDraft })
      if (!result.ok) { setNotice(result.message || code('git.control.prFailed')); return }
      // Keep keyboard navigation inside the workbench when the submitted form is removed.
      if (root.current?.contains(document.activeElement)) root.current.focus({ preventScroll: true })
      setData(undefined)
      setCreated(true)
      setNotice(result.message || code('git.control.prCreated'))
      setRevision(n => n + 1)
    } catch {
      setNotice(code('git.control.prFailed'))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  const { provider, cli, pr } = data?.state ?? {}
  // A refresh can unmount <details> before the browser delivers its queued toggle.
  // Handle summary activation (including Enter/Space) as one controlled update.
  function toggleSection(event: MouseEvent<HTMLElement>, section: 'checks' | 'reviewers', number: number) {
    event.preventDefault()
    setCollapsed(prev => ({ ...prev, [section]: prev[section] === number ? undefined : number }))
  }
  const tally = pr && checkTally(pr.checks)
  const unavailable = data === null ? t('prTab.failed')
    : !provider ? t('prTab.loading')
    : provider === 'none' ? t('prTab.unsupported')
    : cli === 'missing' ? t(`prTab.missing.${provider}`)
    : cli === 'signed-out' ? t(`prTab.signedOut.${provider}`)
    : pr === undefined ? t('prTab.failed') : ''
  return <div className="review-pr" ref={root} tabIndex={-1} role="region" aria-label={code('git.control.pr')}>
    <div className="review-pr-line">
      <GitPullRequest size={16} aria-hidden="true" />
      <strong>{pr && provider && provider !== 'none' ? prNumberLabel(provider, pr.number) : code('git.control.pr')}</strong>
      {pr && provider && provider !== 'none' && <Badge>{t(`prTab.state.${prStateKey(provider, pr)}`)}</Badge>}
      <IconButton ref={refresh} size="sm" label={code('changes.refresh')} icon={<RefreshCw size={14} />} disabled={busy || data === undefined}
        onClick={() => { root.current?.focus({ preventScroll: true }); setNotice(''); setCreated(false); setData(undefined); setRevision(n => n + 1) }} />
    </div>
    {notice && <p role="status" className={created && pr ? 'sr-only' : undefined}>{notice}</p>}
    {unavailable ? <p role="status">{unavailable}</p>
      : pr && provider && provider !== 'none' ? <>
        <div className="review-pr-summary">
          <strong>{pr.title}</strong>
          <p><GitBranch size={14} aria-hidden="true" /><bdi>{t('prTab.branches', { head: pr.head, base: pr.base })}</bdi></p>
        </div>
        {parseExternalUrl(pr.url) && <ExternalAnchor href={pr.url} source="github">{t(`prTab.open.${provider}`)}</ExternalAnchor>}
        {!!pr.workItems?.length && <ul className="review-pr-links" aria-label={t('prTab.workItems')}>
          {pr.workItems.map(item => <li key={item.id}>{parseExternalUrl(item.url)
            ? <ExternalAnchor href={item.url} source="github">{workItemLabel(item.id)}</ExternalAnchor>
            : <span>{workItemLabel(item.id)}</span>}</li>)}
        </ul>}
        {pr.checks.length > 0 && <div className="review-pr-progress" aria-hidden="true">
          {(['pass', 'running', 'fail', 'skipped'] as const).map(state => {
            const count = pr.checks.filter(check => check.state === state).length
            return count ? <span key={state} data-segment={state} style={{ flexGrow: count }} /> : null
          })}
        </div>}
        {pr.checks.length ? <details open={collapsed.checks !== pr.number}>
          <summary onClick={event => toggleSection(event, 'checks', pr.number)}>{t(`prTab.checks.${provider}`)} <span>{tally?.total ? t('prTab.checks.tally', tally) : t(`prTab.checks.${checkStateKey(provider, 'skipped')}`)}</span></summary>
          {pr.checks.map((item, i) => {
            const CheckIcon = checkIcons[item.state]
            return <div className="review-pr-line" key={i} data-check={item.state}>
              <span><CheckIcon size={14} aria-hidden="true" /><bdi>{item.name}</bdi></span>
              <span>{t(`prTab.checks.${checkStateKey(provider, item.state)}`)}</span>
              {item.duration !== null && <small>{t('prTab.duration.seconds', { seconds: item.duration })}</small>}
            </div>
          })}
        </details> : <p>{t('prTab.checks.none')}</p>}
        {pr.reviewers.length ? <details open={collapsed.reviewers !== pr.number}>
          <summary onClick={event => toggleSection(event, 'reviewers', pr.number)}>{t('prTab.reviewers.title')} <span>{pr.reviewers.length}</span></summary>
          {pr.reviewers.map(item => <div key={item.name} className="review-pr-line" data-vote={item.vote}><span><bdi>{item.name}</bdi></span><span>{t(`prTab.vote.${VOTE_KEY[item.vote]}`)}</span></div>)}
        </details> : <p>{t('prTab.reviewers.title')} · 0</p>}
      </> : created ? null : !target ? <p>{provider === 'github' ? code('git.control.prUnavailable') : t('prTab.none')}</p>
      : <form onSubmit={event => { event.preventDefault(); void submit() }}>
        <div className="review-pr-summary">
          <strong>{target.identity}</strong>
          <p><GitBranch size={14} aria-hidden="true" /><bdi>{branch}</bdi></p>
        </div>
        {draft && <Button size="sm" disabled={busy || !!(title || body)} onClick={() => {
          const proposal = draft()
          setTitle(proposal.prTitle.slice(0, 200))
          setBody(proposal.prBody.slice(0, 20000))
        }}><Sparkles size={14} />{code('changes.fromChat')}</Button>}
        <TextField label={code('git.control.prTitle')} value={title} disabled={busy} maxLength={200} onChange={e => setTitle(e.target.value)} />
        <TextArea label={code('git.control.prBody')} rows={4} disabled={busy} maxLength={20000} value={body} onChange={e => setBody(e.target.value)} />
        <TextField label={t('prTab.form.into')} value={base ?? target.base} disabled={busy} mono onChange={e => setBase(e.target.value)} />
        <Checkbox label={code('git.control.prDraft')} checked={asDraft} disabled={busy} onChange={e => setDraft(e.currentTarget.checked)} />
        {target.ahead > 0 && <p>{code('git.control.pushFirst', { count: target.ahead })}</p>}
        <Button type="submit" variant="primary" disabled={!valid} loading={busy}>{code('git.control.prCreate')}</Button>
      </form>}
  </div>
}
