// Owner disposition for the five confirmed first-content misses in Release 50350828580.
// Caps are the observed maxima rounded up to whole milliseconds. Never change the UI baselines.
const exceptions = new Map([
  ['linux Settings · Agents cold: first content against the 38 ms baseline', 60],
  ['linux Settings · Appearance cold: first content against the 35 ms baseline', 60],
  ['linux OxeCode (Code) warm: first content against the 28 ms baseline', 52],
  ['linux Settings · Agents warm: first content against the 27.5 ms baseline', 49],
  ['win32 Settings · Agents cold: first content against the 41 ms baseline', 61],
])

type Measurement = { label: string; value: number; limit: number }

export function acceptedBeta4Risk(
  env: NodeJS.ProcessEnv, version: string, os: string, first: Measurement, second?: Measurement
): boolean {
  if (version !== '1.6.24-beta.4' || env.GITHUB_REPOSITORY !== 'propagno/oxespace' ||
      env.GITHUB_WORKFLOW !== 'Release' || env.GITHUB_ACTOR !== 'propagno' ||
      env.GITHUB_TRIGGERING_ACTOR !== 'propagno' || env.GITHUB_REF_PROTECTED !== 'true') return false
  const rehearsal = env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.GITHUB_REF === 'refs/heads/main'
  const publication = env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF === 'refs/tags/v' + version
  if ((!rehearsal && !publication) || !second || second.label !== first.label || second.limit !== first.limit) return false
  const cap = exceptions.get(os + ' ' + first.label)
  return cap !== undefined && Number.isFinite(first.limit) && first.limit > 0 &&
    [first.value, second.value].every(ms => ms > first.limit && ms <= cap)
}
