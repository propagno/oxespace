import { describe, expect, it } from 'vitest'
import { planShards, shardExclusions, type Profile } from '../../e2e/helpers/ci-shards'
import durations from '../../e2e/helpers/ci-durations.json'

describe('Playwright CI partitions', () => {
  it.each<Profile>(['linux', 'windows', 'acceptance'])('partitions %s by file before loading spec modules', profile => {
    const { groups, loads } = planShards(profile)
    const acceptance = profile === 'acceptance'
    const files = Object.keys(acceptance ? durations.acceptance : durations.smoke)
    expect(groups.flat().sort()).toEqual(files.sort())
    expect(groups.every(group => group.length > 0)).toBe(true)
    expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(5)
    const ignores = groups.map((_, i) => shardExclusions(acceptance ? 'acceptance' : 'smoke',
      (i + 1) + '/4', profile === 'windows' ? 'win32' : 'linux')[0])
    const added = (acceptance ? 'acceptance/' : '') + 'new (unmeasured)+.spec.ts'
    for (const file of [...files, added]) {
      for (const path of ['/work/e2e/' + file, 'D:\\my project\\e2e\\' + file.replaceAll('/', '\\')]) {
        const selected = ignores.flatMap((rule, i) => rule.test(path) ? [] : [i])
        expect(selected, path).toEqual([file === added ? 1 : groups.findIndex(group => group.includes(file))])
      }
    }
  })

  it('keeps incompatible long jobs apart and reserves benchmark capacity', () => {
    const { groups } = planShards('linux')
    const heavy = groups.find(g => g.includes('polish/pq-07-16.spec.ts'))
    expect(heavy).toBeDefined()
    expect(heavy).not.toBe(groups[3])
    const acceptance = planShards('acceptance')
    const reveal = acceptance.groups.find(g => g.includes('acceptance/TUI-reveal-stub.spec.ts'))
    expect(reveal).toBeDefined()
    expect(reveal).not.toContain('acceptance/PERF-cold-chat.spec.ts')
  })

  it('rejects an invalid partition instead of silently running partial coverage', () => {
    for (const invalid of ['', '0/4', '1/3', '5/4', '1', '1/4 ']) {
      expect(() => shardExclusions('smoke', invalid)).toThrow('Invalid OXE_CI_SHARD')
    }
  })
})
