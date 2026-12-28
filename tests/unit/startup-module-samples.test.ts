// @vitest-environment node
import { expect, it } from 'vitest'
import { moduleSamples, type StartupEvent } from '../../e2e/helpers/startup-module-samples'

const commit = { name: 'oxe:first-commit', ph: 'R', pid: 1, tid: 2, ts: 120 }
const start = { ...commit, name: 'Profile', ts: 90, id: '1', args: { data: { startTime: 90 } } }
const evaluate = { ...commit, name: 'v8.evaluateModule', ts: 100, ph: 'X', dur: 20 }
function chunk(samples: number[], timeDeltas: number[], urls: string[] = []): StartupEvent {
  const nodes = urls.map((url, id) => ({ id, callFrame: { url } }))
  return { ...commit, name: 'ProfileChunk', tid: 7, id: '1', ts: 150,
    args: { data: { cpuProfile: { nodes, samples }, timeDeltas } } }
}

it('counts samples once within evaluation, including chunks flushed after the cutoff', () => {
  const events = [start, evaluate, { ...evaluate, ts: 104, dur: 4 },
    chunk([0, 0, 1], [9, 1, 5], ['file:///private/assets/vendor-xyz.js', 'file:///private/assets/index-xyz.js']),
    { ...chunk([0], [3]), pid: 9 }, { ...chunk([1], [4]), id: '2' },
    chunk([1, 99, 0], [2, 2, 1])]
  expect(moduleSamples(events, commit, 110)).toEqual({
    entry: 2, vendor: 1, otherAsset: 0, gc: 0, unattributed: 1
  })
})

it('ignores evaluation on other threads and rejects incomplete sample times', () => {
  const other = { ...evaluate, tid: 7 }
  expect(moduleSamples([start, other, chunk([0], [11])], commit, 130).unattributed).toBe(0)
  expect(() => moduleSamples([start, evaluate, chunk([0], [])], commit, 130)).toThrow(/timestamps/)
})
