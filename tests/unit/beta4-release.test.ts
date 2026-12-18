// @vitest-environment node
import { expect, it } from 'vitest'
import { acceptedBeta4Risk } from '../../e2e/helpers/beta4-release'

const version = '1.6.24-beta.4'
const env = {
  GITHUB_REPOSITORY: 'propagno/oxespace', GITHUB_WORKFLOW: 'Release', GITHUB_ACTOR: 'propagno',
  GITHUB_TRIGGERING_ACTOR: 'propagno', GITHUB_REF_PROTECTED: 'true',
  GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/tags/v' + version
}
const first = { label: 'Settings · Agents cold: first content against the 38 ms baseline', limit: 54.7, value: 59.6 }

it('limits the owner decision to the protected beta.4 publication and rehearsal', () => {
  const accepts = (overrides: NodeJS.ProcessEnv, pkg = version) =>
    acceptedBeta4Risk({ ...env, ...overrides }, pkg, 'linux', first, first)
  expect(accepts({})).toBe(true)
  expect(accepts({ GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main' })).toBe(true)
  for (const key of Object.keys(env)) expect(accepts({ [key]: undefined })).toBe(false)
  expect(accepts({ GITHUB_REF: 'refs/heads/main' })).toBe(false)
  expect(accepts({ GITHUB_WORKFLOW: 'CI' })).toBe(false)
  expect(accepts({ GITHUB_EVENT_NAME: 'pull_request' })).toBe(false)
  expect(accepts({ GITHUB_REF: 'refs/tags/v1.6.24' }, '1.6.24')).toBe(false)
  expect(accepts({ GITHUB_REF: 'refs/tags/v1.6.24-beta.5' })).toBe(false)
})

it('accepts only the five observed cells with two complete, bounded measurements', () => {
  for (const [os, surface, baseline, limit, cap] of [
    ['linux', 'Settings · Agents cold', 38, 54.7, 60],
    ['linux', 'Settings · Appearance cold', 35, 51.7, 60],
    ['linux', 'OxeCode (Code) warm', 28, 44.7, 52],
    ['linux', 'Settings · Agents warm', 27.5, 44.2, 49],
    ['win32', 'Settings · Agents cold', 41, 57.7, 61],
  ] as const) {
    const check = { label: surface + ': first content against the ' + baseline + ' ms baseline', value: cap, limit }
    expect(acceptedBeta4Risk(env, version, os, check, check)).toBe(true)
    expect(acceptedBeta4Risk(env, version, os, check)).toBe(false)
    expect(acceptedBeta4Risk(env, version, os === 'linux' ? 'win32' : 'linux', check, check)).toBe(false)
    for (const value of [NaN, Infinity, -1, cap + 0.1]) {
      expect(acceptedBeta4Risk(env, version, os, check, { ...check, value })).toBe(false)
      expect(acceptedBeta4Risk(env, version, os, { ...check, value }, check)).toBe(false)
    }
    const blank = { ...check, label: surface + ': blank' }
    expect(acceptedBeta4Risk(env, version, os, blank, blank)).toBe(false)
    expect(acceptedBeta4Risk(env, version, os, check, blank)).toBe(false)
  }
})
