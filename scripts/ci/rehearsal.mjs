import { appendFileSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { approved, inspect, waitForPush } from './desktop-evidence.mjs'
import { setTimeout as sleep } from 'node:timers/promises'

const env = process.env
const sha = env.GITHUB_SHA
const version = env.CANDIDATE
const final = process.argv[2] === 'final'
const mode = ['reuse', 'full'].includes(env.MODE) ? env.MODE : 'observe'
const repo = 'propagno/oxespace'
const url = 'https://github.com/' + repo + '/actions/runs/'
const output = (name, value) => appendFileSync(env.GITHUB_OUTPUT, name + '=' + value + '\n')

async function get(endpoint) {
  const response = await fetch('https://api.github.com/repos/' + repo + '/' + endpoint, {
    headers: { Authorization: 'Bearer ' + env.GH_TOKEN, Accept: 'application/vnd.github+json' },
    redirect: 'error', signal: AbortSignal.timeout(15000)
  })
  if (!response.ok) throw Error('GitHub HTTP ' + response.status)
  return response.json()
}

if (env.GITHUB_REPOSITORY !== repo || env.GITHUB_REF !== 'refs/heads/main' ||
    env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || env.REHEARSAL_SHA !== sha ||
    execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== sha ||
    JSON.parse(readFileSync('package.json', 'utf8')).version !== version) throw Error('Invalid rehearsal checkout')

const lookup = () => inspect(get, { sha, version })
let decision = { route: 'strict', reason: 'Full verification selected' }
try {
  if (!final && mode === 'reuse') decision = await waitForPush(lookup, sleep)
  if (final && (mode === 'observe' || env.ROUTE === 'reuse')) decision = await lookup()
} catch (error) {
  console.warn('Evidence lookup:', error.message)
  decision = { route: 'block', reason: 'Cannot verify Actions metadata' }
}
const source = decision.source || env.SOURCE
const [id, attempt] = source?.split('/') || []
const link = id ? '[push ' + id + ', attempt ' + attempt + '](' + url + id + '/attempts/' + attempt + ')' : 'no confirmed push'
const summary = [
  '### Desktop verification (' + mode + ')',
  sha + ' · ' + version + ' · ' + link,
  decision.route + ' — ' + decision.reason,
  '[Rehearsal diagnostics](' + url + env.GITHUB_RUN_ID + ')'
]
if (final) {
  const confirmed = decision.route === 'reuse' && !!env.SOURCE && env.SOURCE === decision.source && mode === 'reuse'
  if (env.ROUTE === 'reuse' && !confirmed) summary.push('Source confirmation changed or expired. Start a new rehearsal.')
  const ok = approved({
    plan: env.PLAN, producer: env.PRODUCER, acceptance: env.ACCEPTANCE, verify: env.VERIFY,
    route: env.ROUTE, confirmed, sameCandidate: env.SAME_CANDIDATE === 'true'
  })
  summary.push('Selected ' + env.ROUTE + ' · strict CI ' + env.VERIFY + ' · producer ' + env.PRODUCER +
    ' · acceptance ' + env.ACCEPTANCE + ' · approved ' + ok)
  if (!ok) process.exitCode = 1
} else {
  output('route', decision.route)
  output('source', decision.source || '')
  output('mode', mode)
  if (decision.route === 'pending' || decision.route === 'block') {
    summary.push('No second CI started. Inspect the push and retry this decision after completion.')
    process.exitCode = 1
  }
}
appendFileSync(env.GITHUB_STEP_SUMMARY, summary.join('\n\n') + '\n')
console.log(summary.join('\n'))
