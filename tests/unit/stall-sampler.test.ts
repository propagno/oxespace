import { it, expect } from 'vitest'
import { stallFrames } from '../../electron/main/services/perf/stall-sampler'

it('keeps only line/column stacks in the blocked interval and removes paths and names', () => {
  const frame = { functionName: 'private', url: 'file:///private/out/main/index.js', scriptId: '123', lineNumber: 20, columnNumber: 41 }
  const result = stallFrames({ startTime: 0, endTime: 1000000, timeDeltas: [100000, 800000], samples: [1, 2], nodes: [
    { id: 1, callFrame: frame, children: [2] },
    { id: 2, callFrame: { ...frame, lineNumber: 99 } }
  ] }, 300)
  expect(result).toEqual([['100:42 21:42', 1]])
})
