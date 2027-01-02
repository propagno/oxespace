import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error Runtime policy runs without transpilation on GitHub runners.
import { approved, inspect, required, waitForPush } from '../../scripts/ci/desktop-evidence.mjs'
// @ts-expect-error Shared producer/consumer CLI.
import { artifactName, bundleDigest } from '../../scripts/ci/acceptance-bundle.mjs'

const sha = 'a'.repeat(40)
const version = '1.6.33'
const stable = 'v1.6.32'
const now = Date.parse('2027-01-01T12:00:00Z')
const start = new Date(now - 60000).toISOString()
const workflow = { path: '.github/workflows/ci.yml', id: 44 }
const repository = { full_name: 'propagno/oxespace' }
const success = { status: 'completed', conclusion: 'success' }
const run = { id: 12, run_attempt: 2, head_sha: sha, run_started_at: start, workflow_id: workflow.id,
  path: workflow.path, repository, head_repository: repository, event: 'push', head_branch: 'main', ...success }
const marker = 'Desktop-v1 ' + sha + ' ' + version + ' 2 ' + stable
function fixture() {
  const jobs = (required as string[]).map((name, id) => ({
    ...success, id, name, run_id: 12, run_attempt: 2, head_sha: sha, started_at: start,
    steps: (name === 'CI result' ? [marker] : name.endsWith(', 4/4)') ? ['Original performance passed'] : [])
      .map(label => ({ name: label, ...success }))
  }))
  let reads = 0
  const data = { run: { ...run }, stable, jobs, race: false, absent: false }
  const get = async (url: string) => {
    if (url === 'actions/workflows/ci.yml') return workflow
    if (url === 'releases/latest') return { tag_name: data.stable }
    if (url.startsWith('actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=' + sha)) {
      if (data.absent) return { total_count: 0, workflow_runs: [] }
      if (data.race && ++reads === 2) data.run.run_attempt++
      return { total_count: 1, workflow_runs: [{ ...data.run }] }
    }
    expect(url).toContain('actions/runs/12/attempts/2/jobs?')
    return { total_count: jobs.length, jobs: url.endsWith('page=1') ? jobs.slice(0, 10) : jobs.slice(10) }
  }
  return { data, decide: () => inspect(get, { sha, version }, now), job: (name: string) => jobs.find(j => j.name === name)! }
}

describe('Main evidence', () => {
  it('requires both API pages, full policy and both original passes', async () => {
    const { decide, data } = fixture()
    expect(await decide()).toMatchObject({ route: 'reuse', source: '12/2' })
    for (const j of data.jobs) {
      j.conclusion = 'skipped'
      expect((await decide()).route, j.name).not.toBe('reuse')
      j.conclusion = 'success'
    }
  })
  it.each([{ event: 'pull_request' }, { event: 'workflow_dispatch' }, { path: 'nightly.yml' },
    { workflow_id: 45 }, { head_branch: 'feature' }, { head_sha: 'f'.repeat(40) },
    { head_repository: { full_name: 'fork/oxespace' } }])('rejects foreign evidence %j', async change => {
    const { data, decide } = fixture()
    Object.assign(data.run, change)
    expect((await decide()).route).toBe('block')
  })
  it('rejects a race, altered job and altered checkout', async () => {
    const { data, decide, job } = fixture()
    job('CI result').steps[0].name = marker.replace(sha, 'b'.repeat(40))
    expect((await decide()).route).toBe('block')
    job('CI result').steps[0].name = marker
    data.jobs[0].head_sha = 'b'.repeat(40)
    expect((await decide()).route).toBe('block')
    data.jobs[0].head_sha = sha
    data.race = true
    expect((await decide()).route).toBe('block')
  })
  it('falls back for another baseline, a partial retry, expired or missing evidence and cancellation', async () => {
    const { data, decide, job } = fixture()
    data.stable = 'v1.6.31'
    expect((await decide()).route).toBe('strict')
    data.stable = stable
    data.jobs[0].started_at = '2026-12-01T00:00:00Z'
    expect((await decide()).route).toBe('strict')
    data.jobs[0].started_at = start
    data.run.run_started_at = '2026-12-01T00:00:00Z'
    expect((await decide()).route).toBe('strict')
    data.run.run_started_at = start
    data.run.conclusion = 'cancelled'
    expect((await decide()).route).toBe('strict')
    data.run.conclusion = 'success'
    job('CI result').steps = []
    expect((await decide()).route).toBe('strict')
  })
  it.each(['windows', 'linux'])('blocks a masked miss even on a green %s push', async os => {
    const { job, decide } = fixture()
    const gate = job('E2E and native tests (' + os + '-x64, 4/4)')
    gate.steps[0].name = 'Original performance failed'
    expect((await decide()).route).toBe('block')
    gate.steps = []
    expect((await decide()).route).toBe('strict')
    job('CI result').conclusion = 'failure'
    expect((await decide()).route).toBe('block')
  })
  it('blocks even a successful recheck and refuses duplicated job identities', async () => {
    const { data, decide } = fixture()
    data.jobs.push({ ...data.jobs[0], name: 'Performance gate recheck (linux-x64)', id: 1000 })
    expect((await decide()).reason).toContain('recheck')
    data.jobs.push(data.jobs[0])
    expect((await decide()).reason).toContain('Ambiguous')
  })
  it('rejects truncated or ambiguous pages', async () => {
    const incomplete = async (url: string) => url.endsWith('ci.yml') ? workflow : { total_count: 1, workflow_runs: [] }
    await expect(inspect(incomplete, { sha, version }, now)).rejects.toThrow('Incomplete')
    const ambiguous = async (url: string) => url.endsWith('ci.yml') ? workflow : { total_count: 2, workflow_runs: [run, run] }
    expect((await inspect(ambiguous, { sha, version }, now)).route).toBe('block')
  })
  it('allows discovery lag but never duplicates active CI at timeout', async () => {
    const { data, decide } = fixture()
    let elapsed = 0
    const wait = () => waitForPush(decide, (ms: number) => { elapsed += ms }, () => elapsed)
    data.absent = true
    expect((await wait()).route).toBe('strict')
    expect(elapsed).toBe(90000)
    data.absent = false
    data.run.status = 'in_progress'
    expect((await wait()).route).toBe('pending')
    expect(elapsed).toBe(2490000)
    expect((await waitForPush(decide, () => { data.run.status = 'completed' })).route).toBe('reuse')
  })
})

describe('Rehearsal result', () => {
  const valid = { plan: 'success', producer: 'success', acceptance: 'success', sameCandidate: true }
  const strict = { ...valid, route: 'strict', verify: 'success' }
  const reuse = { ...valid, route: 'reuse', verify: 'skipped', confirmed: true }
  it('accepts exactly one route and demands a fresh confirmation', () => {
    expect(approved(strict)).toBe(true)
    expect(approved(reuse)).toBe(true)
    expect(approved({ ...reuse, confirmed: false })).toBe(false)
    expect(approved({ ...reuse, verify: 'success' })).toBe(false)
    expect(approved({ ...strict, verify: 'skipped' })).toBe(false)
    expect(approved({ ...strict, sameCandidate: false })).toBe(false)
  })
  it.each(['failure', 'skipped', 'cancelled'])('blocks a %s including G9 pt-BR in shard 3/4', status => {
    for (const route of [strict, reuse]) for (const gate of ['plan', 'producer', 'acceptance']) {
      expect(approved({ ...route, [gate]: status })).toBe(false)
    }
  })
  it('binds every file, platform configuration, run, SHA and producer attempt', async () => {
    const root = mkdtempSync(join(tmpdir(), 'acceptance-'))
    try {
      const producer = { run: '100', attempt: '1', sha }
      expect(artifactName(producer)).toContain('ubuntu24-linux-x64-native-both-v1')
      await expect(bundleDigest(root, producer)).rejects.toThrow('Incomplete')
      for (const file of ['native/oxe-pty-daemon', 'renderer/index.html', 'main/index.js', 'preload/index.cjs']) {
        mkdirSync(join(root, file.split('/')[0]))
        writeFileSync(join(root, file), file)
      }
      const digest = await bundleDigest(root, producer)
      for (const change of [{ run: '101' }, { attempt: '2' }, { sha: 'b'.repeat(40) }]) {
        expect(await bundleDigest(root, { ...producer, ...change })).not.toBe(digest)
      }
      writeFileSync(join(root, 'renderer/index.html'), 'tampered')
      expect(await bundleDigest(root, producer)).not.toBe(digest)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
