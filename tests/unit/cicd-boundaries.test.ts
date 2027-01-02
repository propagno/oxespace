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

  it('keeps optional Authenticode bound to the release plan and checks both Windows files', () => {
    const step = release['package-desktop'].steps?.find(s => s.run?.includes('node scripts/ci/windows-publisher.mjs'))
    expect(step).toMatchObject({
      if: "runner.os == 'Windows'",
      env: {
        REQUIRED: "${{ vars.WINDOWS_AUTHENTICODE_REQUIRED || 'false' }}",
        HAS_PIN: "${{ vars.WINDOWS_SIGNER_THUMBPRINT != '' }}",
        HAS_CERTIFICATE: "${{ secrets.WIN_CSC_LINK != '' }}",
        HAS_PASSWORD: "${{ secrets.WIN_CSC_KEY_PASSWORD != '' }}",
        PREVIOUS_STABLE: '${{ needs.plan.outputs.previous }}',
        VERSION: '${{ needs.plan.outputs.version }}'
      }
    })
    expect(step?.run).toContain('Get-AuthenticodeSignature -LiteralPath $file')
    expect(step?.run).toContain('dist/OXESpace-$env:VERSION-x64.exe')
    expect(step?.run).toContain('dist/win-unpacked/OXESpace.exe')
  })

  it('uploads only the updater manifest for the current platform and channel', () => {
    const uploads = release['package-desktop'].steps?.filter(s => s.uses?.startsWith('actions/upload-artifact@'))
    const feed = "${{ contains(needs.plan.outputs.version, '-beta.') && 'beta' || 'latest' }}"
    for (const [installer, suffix] of [['.exe', ''], ['.AppImage', '-linux']]) {
      const paths = uploads?.map(s => String(s.with?.path).trim().split(/\s*\n\s*/))
        .find(paths => paths.some(p => p.endsWith(installer)))
      expect(paths?.filter(p => p.endsWith('.yml'))).toEqual(['dist/' + feed + suffix + '.yml'])
      expect(paths).not.toContain('dist/**')
    }
  })

  it('rehearses the actual strict release jobs on the pinned main commit', () => {
    expect(release.verify).toMatchObject({
      uses: './.github/workflows/ci.yml',
      with: { branch: '${{ needs.plan.outputs.sha }}', strict_perf_gate: true, packaged_smoke_only: false }
    })
    const acceptance = release['acceptance-release']
    expect(acceptance).toMatchObject({
      'runs-on': 'ubuntu-24.04',
      strategy: { 'fail-fast': false, matrix: { shard: [1, 2, 3, 4] } }
    })
    const suite = acceptance.steps?.find(s => s.run?.includes('playwright test'))
    expect(suite?.run).toContain('playwright.acceptance.config.ts')
    for (const step of [suite, ci.e2e.steps?.find(s => s.run?.includes('npm run test:e2e'))]) {
      expect(step).toMatchObject({ env: { OXE_CI_SHARD: '${{ matrix.shard }}/4' } })
      expect(step?.run).not.toContain('--shard')
      expect(step?.run).toContain('--trace retain-on-failure')
    }
    expect(release.rehearsal.needs).toEqual(['plan', 'desktop-route', 'verify', 'acceptance-build', 'acceptance-release'])
    const result = JSON.stringify(release.rehearsal)
    for (const job of release.rehearsal.needs!) expect(result).toContain("needs." + job + ".result")
    expect(result).toContain('node scripts/ci/rehearsal.mjs final')
    expect(result).toContain("needs.desktop-route.result == 'success'")
    expect(result).toContain('needs.plan.outputs.sha == github.sha')
    expect(release.verify.if).toContain("github.ref_type == 'tag' || needs.desktop-route.outputs.route == 'strict'")
    for (const gate of [release['desktop-route'], release.rehearsal]) {
      expect(gate.permissions).toEqual({ contents: 'read', actions: 'read' })
      expect(JSON.stringify(gate)).not.toContain('download-artifact')
    }
    expect(result).toContain('needs.verify.outputs.sha == github.sha')
    expect(result).toContain('needs.verify.outputs.version == needs.plan.outputs.version')
  })

  it('keeps pre-tag dispatch out of all packaging, deployment and signing jobs', () => {
    const commands = release.plan.steps?.map(step => step.run).join('\n')
    expect(commands).toContain('test -z "$REHEARSAL_SHA"')
    expect(commands).toContain('"$GITHUB_REF" != refs/heads/main')
    expect(commands).toContain('"$REHEARSAL_SHA" != "$GITHUB_SHA"')
    for (const [name, job] of Object.entries(release)) {
      if (['plan', 'desktop-route', 'verify', 'acceptance-build', 'acceptance-release', 'rehearsal'].includes(name)) {
        expect(JSON.stringify(job)).not.toMatch(/secrets\.|"environment"/)
      } else {
        expect(job.if, name).toContain("github.ref_type == 'tag'")
      }
    }
  })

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
