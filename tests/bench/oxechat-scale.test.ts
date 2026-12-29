import { expect, test } from 'vitest'
import { createStreamingMarkdownSplitter } from '../../src/components/Threads/streamingMarkdownBlocks'
import { header, measureTable, rows, verifyIds } from './oxechat-scale'

test('scale fixtures reject losses, duplicates and reordered events', () => {
  const events = [0, 1, 2].map(i => ({ type: 'message' as const, role: 'assistant' as const, id: 'm' + i, text: 'Synthetic message ' + i }))
  verifyIds(events, 0, 3)
  expect(() => verifyIds(events.slice(1), 0, 3)).toThrow(/missing/)
  expect(() => verifyIds([events[0], events[0], events[2]], 0, 3)).toThrow(/sequence/)
  expect(() => verifyIds(events.slice().reverse(), 0, 3)).toThrow(/sequence/)
})

test('growing Markdown keeps four cells per body row', () => {
  const split = createStreamingMarkdownSplitter()
  for (const n of [1, 2, 10]) measureTable(split, header + rows.slice(0, n).join(''), n)
})
