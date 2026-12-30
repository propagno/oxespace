// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { GitDiffFile } from '../../shared/types/git'
import { DiffCard } from '../../src/components/Review/DiffCard'
import { readPosition, restorePosition } from '../../src/components/Review/reviewPosition'

afterEach(cleanup)

const file: GitDiffFile = {
  path: 'src/features/sergipe/previous.ts', additions: 2, deletions: 2, mtime: null,
  hunks: [{ header: '@@ -41,2 +51,2 @@', lines: [
    { type: 'removed', oldLineNo: 41, newLineNo: null, content: 'old A' },
    { type: 'removed', oldLineNo: 42, newLineNo: null, content: 'old B' },
    { type: 'added', oldLineNo: null, newLineNo: 51, content: 'new A' },
    { type: 'added', oldLineNo: null, newLineNo: 52, content: 'new B' }
  ] }]
}
const card = (mode: 'unified' | 'side-by-side') => <DiffCard file={file} workspaceId="demo" diffMode={mode}
  isSelected isReviewed={false} onToggleReviewed={() => {}} onSelect={() => {}} />

// jsdom does not lay out table rows. Model the same fixed line height for both views.
function layout(container: HTMLElement) {
  container.querySelectorAll<HTMLElement>('.diff-line--commentable').forEach((row, index) => {
    row.getBoundingClientRect = () => {
      const top = 40 + 20 * index - container.scrollTop
      return { top, bottom: top + 20 } as DOMRect
    }
  })
}

it.each([
  { side: 'old', line: '42', top: 63 },
  { side: 'new', line: '52', top: 103 }
])('returns to the $side side of a replacement at the same offset', ({ side, line, top }) => {
  const { container, rerender } = render(card('unified'))
  Object.defineProperty(container, 'clientHeight', { value: 200 })
  layout(container)
  container.scrollTop = top
  const before = readPosition(container)!
  expect(before).toEqual({ side, line, offset: -3 })
  rerender(card('side-by-side'))
  layout(container)
  restorePosition(container, before)
  expect(container.scrollTop).toBe(63)
  const split = readPosition(container, before)!
  expect(split).toEqual(before)
  rerender(card('unified'))
  layout(container)
  restorePosition(container, split)
  expect(container.scrollTop).toBe(top)
  expect(container.querySelector('.review-card-path')?.textContent).toBe(file.path)
})

it('leaves the file header and missing lines alone', () => {
  const { container } = render(card('unified'))
  expect(readPosition(container)).toBeUndefined()
  container.scrollTop = 10
  restorePosition(container, { side: 'old', line: '987', offset: -5 })
  expect(container.scrollTop).toBe(10)
})
