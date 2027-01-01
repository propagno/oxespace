import { expect, it } from 'vitest'
import { levels } from '../../src/components/Factory/levels'

it.each([1, 4, 12])('preserves plan order across %i parallel checks', count => {
  const checks = Array.from({ length: count }, (_, i) => ({ id: String(i), dependsOn: ['candidate'] }))
  const gate = { id: 'gate', dependsOn: checks.map(c => c.id) }
  const candidate = { id: 'candidate', dependsOn: ['base'] }
  const base = { id: 'base', dependsOn: [] }
  expect(levels([gate, ...checks, candidate, base])).toEqual([[base], [candidate], checks, [gate]])
})

it('rejects missing parents, duplicate ids and cycles', () => {
  const a = { id: 'a', dependsOn: ['b'] }
  expect(levels([a])).toEqual([])
  expect(levels([a, a])).toEqual([])
  expect(levels([a, { id: 'b', dependsOn: ['a'] }])).toEqual([])
})
