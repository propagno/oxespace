// Cross-run trust is restricted to GitHub's job and step metadata. No artifact or log parsing.
const repo = 'propagno/oxespace'
const path = '.github/workflows/ci.yml'
const platforms = ['linux-x64', 'windows-x64']
const shards = (prefix, n) => Array.from({ length: n }, (_, i) => prefix + ', ' + (i + 1) + '/' + n + ')')
export const required = [
  'Changed paths', 'documents', 'Quick checks (linux-x64)', 'CI result', 'e2e-report',
  'Performance gate recheck plan', 'axe scan (ubuntu)', 'axe scan (windows)',
  ...platforms.flatMap(label => [
    'Build (' + label + ')', 'Brand conformance (' + label + ')',
    'Unit and integration tests (' + label + ')',
    ...shards('Unit and integration tests (' + label, label === 'linux-x64' ? 4 : 8),
    ...shards('E2E and native tests (' + label, 4)
  ]),
  ...['docker','podman'].map(engine => 'OxeQuery live tests (' + engine + '; PostgreSQL, MongoDB, SSH, TLS)'),
  ...['12-alpine, MongoDB 5.0','14-alpine, MongoDB 6.0','17-alpine, MongoDB 8.0']
    .map(pair => 'OxeQuery live tests (PostgreSQL ' + pair + ')')
]

async function pages(get, url, key) {
  const rows = []
  let total
  for (let page = 1; ; page++) {
    const body = await get(url + (url.includes('?') ? '&' : '?') + 'per_page=100&page=' + page)
    total ??= body.total_count
    if (!Number.isSafeInteger(total) || body.total_count !== total || !Array.isArray(body[key])) throw Error('Unstable API pagination')
    rows.push(...body[key])
    if (rows.length === total) return rows
    if (rows.length > total || !body[key].length) throw Error('Incomplete API pagination')
  }
}

const result = (route, reason, source) => ({ route, reason, source })
const block = (msg, src) => result('block', msg, src)
const strict = (msg, src) => result('strict', msg, src)
const key = r => r.id + '/' + r.run_attempt
function identity(r, workflow, sha) {
  return r.repository?.full_name === repo && r.head_repository?.full_name === repo &&
    r.path === path && r.workflow_id === workflow.id && r.event === 'push' &&
    r.head_branch === 'main' && r.head_sha === sha && Number.isSafeInteger(r.id) &&
    Number.isSafeInteger(r.run_attempt) && r.run_attempt > 0
}

export function evaluate(run, jobs, stable, version, now) {
  const source = key(run)
  const start = Date.parse(run.run_started_at)
  if (run.conclusion === 'cancelled') return strict('Cancelled push', source)
  if (jobs.some(j => j.run_id !== run.id || j.head_sha !== run.head_sha || j.run_attempt !== run.run_attempt))
    return block('Job identity mismatch', source)
  const byName = new Map(jobs.map(j => [j.name, j]))
  if (byName.size !== jobs.length || new Set(jobs.map(j => j.id)).size !== jobs.length) return block('Ambiguous jobs', source)
  if (run.conclusion === 'failure' || required.some(name => byName.get(name)?.conclusion === 'failure'))
    return block('Mandatory push failure', source)
  for (const label of platforms) {
    const steps = byName.get('E2E and native tests (' + label + ', 4/4)')?.steps ?? []
    if (steps.some(s => s.name === 'Original performance failed' && s.conclusion === 'success'))
      return block('Original performance failed on ' + label, source)
  }
  if (jobs.some(j => j.name.startsWith('Performance gate recheck (') && j.conclusion === 'success'))
    return block('Performance required a recheck', source)
  if (run.conclusion !== 'success') return strict('Push did not succeed', source)
  if (!Number.isFinite(start) || start > now || now - start > 24 * 3600_000) return strict('Expired or missing timestamp', source)
  const missing = required.find(name => {
    const j = byName.get(name)
    return j?.status !== 'completed' || j.conclusion !== 'success' || !(Date.parse(j.started_at) >= start)
  })
  if (missing) return strict('Incomplete attempt: ' + missing, source)
  const markers = byName.get('CI result').steps?.filter(s => s.name.startsWith('Desktop-v1 ')) ?? []
  if (!markers.length || (markers.length === 1 && markers[0].conclusion === 'skipped')) return strict('Missing policy evidence', source)
  if (markers.length !== 1 || markers[0].conclusion !== 'success') return block('Invalid policy record', source)
  const expected = ['Desktop-v1', run.head_sha, version, run.run_attempt].join(' ')
  if (!markers[0].name.startsWith(expected + ' ')) return block('Checkout, version or attempt mismatch', source)
  if (!/^v\d+\.\d+\.\d+$/.test(stable) || markers[0].name !== expected + ' ' + stable)
    return strict('Different upgrade baseline', source)
  for (const label of platforms) {
    const steps = byName.get('E2E and native tests (' + label + ', 4/4)').steps ?? []
    const direct = steps.filter(s => s.name === 'Original performance passed')
    if (direct.length !== 1 || direct[0].conclusion !== 'success') return strict('No direct performance proof for ' + label, source)
  }
  const expires = new Date(start + 24 * 3600_000).toISOString()
  return result('reuse', 'Full push and direct performance passed. Baseline ' + stable + ', valid until ' + expires, source)
}

export async function inspect(get, { sha, version }, now = Date.now()) {
  if (!/^[a-f0-9]{40}$/.test(sha) || !version) return block('Invalid candidate')
  const workflow = await get('actions/workflows/ci.yml')
  if (workflow.path !== path || !Number.isSafeInteger(workflow.id)) return block('Unexpected workflow')
  const list = async () => pages(get, 'actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=' + sha, 'workflow_runs')
  const runs = await list()
  if (!runs.length) return result('absent', 'No matching push')
  if (runs.length !== 1 || !identity(runs[0], workflow, sha)) return block('Ambiguous or mismatched push')
  const run = { ...runs[0] }
  const source = key(run)
  if (run.status !== 'completed') return result('pending', 'Push still active', source)
  const jobs = await pages(get, 'actions/runs/' + run.id + '/attempts/' + run.run_attempt + '/jobs', 'jobs')
  const stable = (await get('releases/latest')).tag_name
  const current = await list()
  if (current.length !== 1 || !identity(current[0], workflow, sha) || key(current[0]) !== source ||
      current[0].status !== 'completed' || current[0].conclusion !== run.conclusion) return block('Source changed during decision', source)
  return evaluate(run, jobs, stable, version, now)
}

export async function waitForPush(lookup, sleep, clock = Date.now) {
  const start = clock()
  let seen
  for (;;) {
    const decision = await lookup()
    if (seen && seen !== decision.source) return block('Source disappeared or changed', seen)
    if (decision.route === 'absent') {
      if (clock() - start >= 90000) return strict(decision.reason)
      await sleep(15000)
    } else if (decision.route === 'pending') {
      seen = decision.source
      if (clock() - start >= 40 * 60000) return decision
      await sleep(60000)
    } else return decision
  }
}

export function approved({ plan, producer, acceptance, verify, route, confirmed, sameCandidate }) {
  return plan === 'success' && producer === 'success' && acceptance === 'success' && sameCandidate &&
    ((route === 'strict' && verify === 'success') ||
     (route === 'reuse' && verify === 'skipped' && confirmed === true))
}
