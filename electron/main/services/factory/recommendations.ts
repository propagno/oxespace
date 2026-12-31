import { execGit } from '../../utils/safe-git'

/** Observe a local branch only. A missing repository may still be used to draft a plan. */
export async function observeBase(root: string, requested?: string) {
  const read = async (...args: string[]) => {
    const result = await execGit(root, args, { timeout: 5000, maxBuffer: 4096 })
    if (result.configChanged?.length) return ''
    return result.stdout.trim()
  }
  try {
    const baseRef = requested ?? await read('symbolic-ref', '--quiet', '--short', 'HEAD')
    if (!/^[a-zA-Z0-9_][a-zA-Z0-9_/-]{0,100}$/.test(baseRef) || /\/\/|\/$/.test(baseRef)) return
    const baseSha = await read('rev-parse', '--verify', 'refs/heads/' + baseRef + '^{commit}')
    if (/^[a-f0-9]{40}$/.test(baseSha)) return { baseRef, baseSha }
  } catch { /* Detached HEAD, no commit, or Git unavailable. Never infer a SHA. */ }
}

/** Read tracked metadata at HEAD only. Instructions and scripts never grant permissions. */
export async function recommendations(root: string, goal: string, active: number, limit: number) {
  const read = async (...args: string[]) => {
    try { return (await execGit(root, args, { timeout: 3000, maxBuffer: 65536 })).stdout }
    catch { return '' }
  }
  const base = await observeBase(root)
  const ref = base?.baseSha ?? 'HEAD'
  const tree = await read('ls-tree', '--name-only', ref)
  const names = new Set(tree.split(/\r?\n/))
  let test = false
  if (names.has('package.json')) {
    try { test = typeof JSON.parse(await read('show', ref + ':package.json'))?.scripts?.test === 'string' }
    catch { /* Malformed or oversized metadata is not executable. */ }
  }
  const risk = /auth|pagament|payment|data|dados|login|credential|token|senha|migra|offline|duplic/i.test(goal)
  const docs = !risk && /readme|documentation|documentação|docs\b/i.test(goal)
  const author = docs ? 'documentation' : 'author'
  const roles = [author, 'check', ...(docs ? [] : ['independent_review']), ...(risk ? ['risk_review'] : []), 'delivery']
  const proposed = roles.map(role => ({
    role,
    after: role === author ? [] : role === 'delivery' ? roles.filter(id => id !== author && id !== role) : [author],
    reason: role === 'check' ? test ? 'TEST_SCRIPT_FOUND' : 'WHITESPACE_ONLY'
      : role === 'risk_review' ? 'HIGH_RISK_REGRESSION' : role === 'delivery' ? 'HUMAN_MERGE' :
        role === 'independent_review' ? 'SEPARATE_REVIEWER' : 'OBJECTIVE_OWNER'
  }))
  return { base: base ?? null, roles, proposed, reason: risk ? 'HIGH_RISK_REGRESSION' : docs ? 'DOCS_ONLY' : 'FUNCTIONAL_CHANGE',
    checks: test ? ['git-diff', 'npm-test'] : ['git-diff'],
    project: { instructions: names.has('AGENTS.md'), documentation: names.has('docs') || names.has('README.md') },
    restrictions: [...(!test ? ['NO_AUTOMATED_REGRESSION_BOUND'] : []), ...(active >= limit ? ['CONCURRENCY_LIMIT'] : [])],
    excluded: docs ? ['risk_review', 'independent_review'] : risk ? [] : ['risk_review'],
    alternatives: ['manual_merge', 'explicit_profile_selection'], active, limit }
}
