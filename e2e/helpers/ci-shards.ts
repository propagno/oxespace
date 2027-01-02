import durations from './ci-durations.json' with { type: 'json' }

type Suite = 'smoke' | 'acceptance'
export type Profile = 'linux' | 'windows' | 'acceptance'

// Seconds already spent on shard 1 (native tests and Query coverage) and 4 (performance).
// Use integer weights and code-unit ordering so every runner computes the same partition.
export function planShards(profile: Profile) {
  const loads = { linux: [65, 0, 0, 267], windows: [95, 0, 0, 294], acceptance: [0, 0, 0, 0] }[profile]
  const files: [string, number][] = profile === 'acceptance'
    ? Object.entries(durations.acceptance)
    : Object.entries(durations.smoke).map(([file, times]) => [file, times[profile === 'linux' ? 0 : 1]])
  const groups = loads.map(() => [] as string[])
  for (const [file, seconds] of files.sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0))) {
    const index = loads.indexOf(Math.min(...loads))
    groups[index].push(file)
    loads[index] += seconds
  }
  return { groups, loads }
}

// Apply before Playwright loads spec modules. The second shard also takes every unknown
// file, so adding or renaming a spec never requires updating a CI allowlist.
export function shardExclusions(suite: Suite, shard = process.env.OXE_CI_SHARD, platform = process.platform): RegExp[] {
  if (shard === undefined) return []
  if (!/^[1-4]\/4$/.test(shard)) throw Error('Invalid OXE_CI_SHARD')
  const index = Number(shard[0]) - 1
  const profile = suite === 'acceptance' ? suite : platform === 'win32' ? 'windows' : 'linux'
  const { groups } = planShards(profile)
  const fallback = index === 1
  const files = fallback ? groups.flatMap((group, i) => i === index ? [] : group) : groups[index]
  const names = files.map(file => file.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&').replaceAll('/', '[/\\\\]'))
  const pattern = '[/\\\\]e2e[/\\\\](?:' + names.join('|') + ')$'
  return [new RegExp(fallback ? pattern : '^(?!.*' + pattern + ')')]
}
