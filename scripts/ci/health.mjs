import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function health(runs) {
  const groups = new Map()
  for (const r of runs) {
    if (r.status !== 'completed') continue
    const name = r.path.split('/').at(-1).replace(/[^a-z0-9_.-]/gi, '') + ' / ' + r.event
    if (!groups.has(name)) groups.set(name, [])
    groups.get(name).push(r)
  }
  const rows = []
  for (const [name, group] of groups) {
    const count = state => group.filter(r => r.conclusion === state).length
    const green = group.filter(r => r.conclusion === 'success')
    const p95 = green.map(r => (Date.parse(r.updated_at) - Date.parse(r.created_at)) / 60000).sort((a,b) => a-b)[Math.ceil(green.length * .95) - 1]
    const budget = { 'ci.yml / pull_request': 25, 'ci.yml / push': 40, 'release.yml / push': 60 }[name]
    rows.push({ name, total: group.length, green: green.length, failed: count('failure'),
      cancelled: count('cancelled'), repeated: group.filter(r => r.run_attempt > 1).length,
      p95: p95?.toFixed(1) ?? '—', budget: budget ?? '—', over: green.length >= 5 && p95 > budget })
  }
  return rows
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const get = route => JSON.parse(execFileSync('gh', ['api', 'repos/propagno/oxespace/' + route], { encoding: 'utf8', maxBuffer: 10_000_000 }))
  const runs = get('actions/runs?per_page=100').workflow_runs
  const rows = health(runs)
  const lines = ['## Engineering health · last 100 runs, completed only', '',
    'Times include retries and approvals. Repeated runs do not establish flakiness.', '',
    '| Workflow / event | Total | Green | Failed | Cancelled | Repeated | Green p95 min | Budget min |',
    '|---|---:|---:|---:|---:|---:|---:|---:|']
  for (const row of rows) {
    lines.push('| ' + Object.values(row).slice(0,8).join(' | ') + ' |')
    if (row.over) console.warn('::warning::Investigate p95 for ' + row.name)
  }
  const storage = get('actions/cache/usage')
  lines.push('', 'Cache bytes: ' + storage.active_caches_size_in_bytes)
  const alerts = []
  for (const file of ['android.yml', 'nightly.yml']) {
    const status = get('actions/workflows/' + file).state
    const latest = get('actions/workflows/' + file + '/runs?event=schedule&per_page=1').workflow_runs[0]
    lines.push('', file + ' — ' + status + ', latest schedule ' + (latest?.created_at ?? 'missing'))
    if (status !== 'active' || !latest || Date.now() - Date.parse(latest.created_at) > 50 * 3600000) alerts.push(file)
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n')
  console.log(lines.join('\n'))
  if (alerts.length) throw new Error('Scheduled coverage unavailable: ' + alerts.join(', '))
}
