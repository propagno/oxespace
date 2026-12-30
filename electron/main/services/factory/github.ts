import type { DeliveryStatus, FactorySnapshot } from '../../../../shared/types/factory'
import type { Effect, Target } from './runtime'
import { observeMerge } from './evidence'
import { ensure } from './policy'

type Git = (cwd: string, args: string[]) => Promise<string>
type Gh = (args: string[]) => Promise<string>
type Check = { state?: string; status?: string; conclusion?: string }
interface Pull {
  id: string; number: number; url: string; headRefName: string; headRefOid: string
  baseRefName: string; baseRefOid: string; state: 'OPEN' | 'CLOSED' | 'MERGED'
  isCrossRepository: boolean; headRepository?: { name: string }; headRepositoryOwner?: { login: string }
  mergeCommit?: { oid: string }; reviewDecision?: string; mergeable?: string
  statusCheckRollup?: Check[]
}
const fields = 'id,number,url,headRefName,headRefOid,baseRefName,baseRefOid,state,isCrossRepository,headRepository,headRepositoryOwner,mergeCommit,reviewDecision,mergeable,statusCheckRollup'
export async function githubTarget(root: string, run: FactorySnapshot, git: Git): Promise<Target> {
  const url = await git(root, ['remote', 'get-url', '--push', '--all', 'origin'])
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?$/i.exec(url)
  ensure(match && !match[1].split('/').some(p => /^\.+$/.test(p)), 'GITHUB_HTTPS_REQUIRED')
  const repo = match[1]
  ensure(repo.toLowerCase() !== 'propagno/oxespace', 'MAINTAINER_ONLY')
  ensure(run.candidateSha && /^[a-f0-9]{40}$/.test(run.candidateSha), 'INVALID_CANDIDATE')
  const base = run.baseRef
  const head = 'factory/' + run.runId
  return { repo, base, head, sha: run.candidateSha, baseSha: run.baseSha }
}

export async function githubDelivery(root: string, run: FactorySnapshot, target: Target, effect: Effect | 'observe',
  git: Git, gh: Gh, authorize: () => Promise<void>): Promise<DeliveryStatus> {
  const { repo, head, sha, base } = target
  const url = 'https://github.com/' + repo
  const remoteRef = async (ref: string) => {
    const result = await git(root, ['ls-remote', '--refs', url + '.git', 'refs/heads/' + ref])
    if (!result) return undefined
    const [oid, branch] = result.split(/\s+/)
    ensure(branch === 'refs/heads/' + ref && /^[a-f0-9]{40}$/.test(oid), 'INVALID_REF')
    return oid
  }
  const baseSha = await remoteRef(base)
  let pushed = await remoteRef(head)
  if (effect === 'push' && !pushed) {
    ensure(baseSha === target.baseSha, 'BASE_CHANGED')
    await authorize()
    await git(root, ['push', '--porcelain', '--no-follow-tags', '--recurse-submodules=no', url + '.git', sha + ':refs/heads/' + head])
    pushed = await remoteRef(head)
  }
  const status: DeliveryStatus = { push: pushed === sha ? 'pushed' : 'unknown', merge: 'unknown',
    checks: 'unknown', review: 'unknown', queued: false }
  if (pushed && pushed !== sha) return { ...status, reasonCode: 'HEAD_CHANGED' }
  const lookup = async (): Promise<Pull | undefined> => {
    if (run.delivery?.pr) return JSON.parse(await gh(['pr', 'view', String(run.delivery.pr.number), '--repo', url, '--json', fields]))
    const rows: Pull[] = JSON.parse(await gh(['pr', 'list', '--repo', url, '--state', 'all', '--base', base,
      '--head', head, '--limit', '2', '--json', fields]))
    ensure(Array.isArray(rows) && rows.length <= 1, 'AMBIGUOUS_PR')
    return rows[0]
  }
  let pr = await lookup()
  if (effect === 'create_pr' && !pr) {
    ensure(pushed === sha && baseSha === target.baseSha, 'REMOTE_CHANGED')
    await authorize()
    await gh(['pr', 'create', '--repo', url, '--base', base, '--head', head, '--title', run.title,
      '--body', 'Factory candidate ' + sha])
    pr = await lookup()
  }
  if (!pr) return { ...status, merge: 'pending', reasonCode: pushed === sha ? 'PR_REQUIRED' : 'PUSH_UNKNOWN' }
  ensure(pr.isCrossRepository === false && pr.headRepositoryOwner?.login + '/' + pr.headRepository?.name === repo &&
    pr.baseRefName === base && pr.headRefName === head && pr.headRefOid === sha && pr.id && Number.isSafeInteger(pr.number) &&
    pr.url === url + '/pull/' + pr.number && (!run.delivery?.pr || run.delivery.pr.id === pr.id), 'UNVERIFIED_PR')
  status.pr = { id: pr.id, number: pr.number, url: pr.url, state: pr.state === 'OPEN' ? 'open' : pr.state === 'MERGED' ? 'merged' : 'closed' }
  status.review = pr.reviewDecision === 'APPROVED' ? 'approved' : pr.reviewDecision === 'CHANGES_REQUESTED' ? 'rejected' : 'pending'
  const checks = pr.statusCheckRollup
  if (checks?.length) {
    const results = checks.map(c => c.conclusion || c.state || c.status)
    status.checks = results.every(r => r === 'SUCCESS') ? 'passed'
      : results.some(r => ['FAILURE', 'CANCELLED', 'ERROR', 'TIMED_OUT'].includes(r ?? '')) ? 'failed' : 'pending'
  }
  const observed = observeMerge({ ...target, prId: pr.id }, { ...target, headRepo: repo, prId: pr.id,
    state: pr.state, checks: status.checks, review: status.review, queued: false, mergeSha: pr.mergeCommit?.oid })
  if (pr.state === 'OPEN' && (baseSha !== target.baseSha || pr.baseRefOid !== target.baseSha)) {
    return { ...status, merge: 'blocked', reasonCode: 'BASE_CHANGED' }
  }
  if (pr.state === 'OPEN' && pr.mergeable !== 'MERGEABLE') return { ...status, merge: 'blocked', reasonCode: 'MERGEABILITY_UNKNOWN' }
  return { ...status, ...observed }
}
