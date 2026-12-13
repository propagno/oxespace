// @vitest-environment node
import { readFileSync } from 'node:fs'
import { load } from 'js-yaml'
import { describe, expect, it } from 'vitest'

type Job = {
  if?: string
  permissions?: Record<string, string>
  needs?: string[]
  uses?: string
  steps?: Array<{ uses?: string; run?: string; with?: Record<string, unknown> }>
}

function jobs(name: string): Record<string, Job> {
  return (load(readFileSync('.github/workflows/' + name + '.yml', 'utf8')) as { jobs: Record<string, Job> }).jobs
}

describe('CI and release trust boundaries', () => {
  const ci = jobs('ci')
  const release = jobs('release')
  const nightly = jobs('nightly')

  it('restricts visual baseline writes to the owner on dispatch and rerun', () => {
    const { commit } = jobs('visual')
    expect(commit.if).toContain("github.repository == 'propagno/oxespace'")
    expect(commit.if).toContain("github.actor == 'propagno'")
    expect(commit.if).toContain("github.triggering_actor == 'propagno'")
    expect(commit.if).toContain("github.event_name == 'workflow_dispatch'")
  })

  it('keeps candidate code and artifacts away from status writers', () => {
    for (const job of [ci['ci-result'], ci['e2e-report'], nightly['provider-report']])
      expect(job.permissions).toEqual({ contents: 'read' })
    expect(ci['post-status'].permissions).toEqual({ statuses: 'write' })
    expect(ci['post-status'].if).toContain("github.event_name == 'workflow_dispatch'")
    expect(ci['post-status'].steps?.some(step => step.uses)).toBe(false)
    expect(nightly['provider-publish'].if).toContain("github.ref == 'refs/heads/main'")
    expect(nightly['provider-publish'].steps?.some(step => step.uses?.startsWith('actions/checkout'))).toBe(false)
  })

  it('requires selected checks and never requires internal tooling for a fork', () => {
    expect(ci['ci-result'].needs).toEqual(expect.arrayContaining(['check-origin', 'documents', 'android', 'visual']))
    expect(JSON.stringify(ci['check-origin'])).not.toMatch(/oxe-cc|secrets\./)
    const checks = jobs('validation')
    for (const suite of ['android', 'visual']) {
      expect(ci[suite]).toMatchObject({
        uses: './.github/workflows/validation.yml',
        permissions: { contents: 'read' },
        with: { suite, branch: '${{ needs.changes.outputs.sha }}' }
      })
    }
    for (const key of ['build', 'instrumented', 'compare']) {
      expect(checks[key].steps?.find(step => step.uses?.startsWith('actions/checkout@'))?.with)
        .toMatchObject({ ref: '${{ inputs.branch || github.sha }}', 'persist-credentials': false })
    }
    expect(JSON.stringify(checks)).not.toMatch(/"write"|secrets\./)
    expect(jobs('android')['instrumented-notify'].permissions).toEqual({ issues: 'write' })
    expect(jobs('visual')['compare-issue'].permissions).toEqual({ issues: 'write' })
    expect(JSON.stringify(ci['ci-result'])).toContain('commits/main')
  })

  it('pins every release checkout and gates the sole publisher on a complete candidate', () => {
    expect(release.plan.if).toContain("github.triggering_actor == 'propagno'")
    for (const [id, job] of Object.entries(release)) {
      for (const step of job.steps ?? []) {
        if (step.uses?.startsWith('actions/checkout')) {
          expect(step.with?.ref).toBe(id === 'plan' ? '${{ github.sha }}' : '${{ needs.plan.outputs.sha }}')
          expect(step.with?.['persist-credentials']).toBe(false)
        }
      }
    }
    expect(Object.keys(release).filter(id => release[id].permissions?.contents === 'write')).toEqual(['publish-desktop'])
    expect(release['publish-desktop'].needs).toEqual(expect.arrayContaining(['install-over', 'sign-android']))
    expect(release['install-over'].needs).toContain('package-desktop')
    expect(JSON.stringify(release)).not.toMatch(/--clobber|android-only/)
    expect(JSON.stringify(release['android-build'])).not.toContain('secrets.')
    expect(JSON.stringify(release['sign-android'])).not.toContain('UPDATE_SIGNING_KEY')
  })
})
