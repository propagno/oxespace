import { describe, expect, test } from 'vitest'
import { resizeSplit, type PaneNode } from '../../shared/types/pane-tree'
import { clampDividerDelta, splitMinimum } from '../../src/components/Grid/dividerMinimum'

/**
 * OXE-566 · Splitting refuses a pane under 240 × 120 px, but dragging the divider could leave one at 138 px (QA-Code
 * run 46297687115, 042-dark-wide_J4-drag-splitter--220.png). A divider now keeps each side at the minimum.
 */
const leaf = (paneId: string): PaneNode => ({ kind: 'leaf', paneId })
const sizes = (node: PaneNode | null): number[] => (node as { sizes: number[] }).sizes
const MIN = { splitPx: 1000, minPanePx: 240 }

describe('OXE-566 · a divider respects the split minimum', () => {
  test('dragging past the limit stops each pane at the minimum', () => {
    const tree: PaneNode = { kind: 'split', direction: 'horizontal', children: [leaf('a'), leaf('b')], sizes: [50, 50] }
    expect(clampDividerDelta(tree, [], 0, -40, MIN)).toBe(-26)
    expect(sizes(resizeSplit(tree, [], 0, clampDividerDelta(tree, [], 0, -40, MIN)))).toEqual([24, 76])
    expect(clampDividerDelta(tree, [], 0, 40, MIN)).toBe(26)
    // Inside the limits a move is untouched.
    expect(clampDividerDelta(tree, [], 0, -10, MIN)).toBe(-10)
    // The minimum counts the pane's gutters: 252 px for a column, 132 px for a row.
    expect(splitMinimum('horizontal', 1200, 50)).toEqual({ splitPx: 600, minPanePx: 252 })
    expect(splitMinimum('vertical', 800, 100)).toEqual({ splitPx: 800, minPanePx: 132 })
  })

  test('a side holding a split along the same axis needs room for each of its panes', () => {
    const tree: PaneNode = {
      kind: 'split', direction: 'horizontal', sizes: [60, 40],
      children: [{ kind: 'split', direction: 'vertical', children: [leaf('a'), leaf('b')] }, { kind: 'split', direction: 'horizontal', children: [leaf('c'), leaf('d')] }]
    }
    // The right side has two panes side by side: it keeps 2 × 240 px of 1200 (40%).
    expect(clampDividerDelta(tree, [], 0, 30, { splitPx: 1200, minPanePx: 240 })).toBe(0)
    expect(clampDividerDelta(tree, [], 0, -50, { splitPx: 1200, minPanePx: 240 })).toBe(-40)
  })

  test('a pane already under the minimum is never made smaller, nor forced bigger, and nested dividers are found', () => {
    const tree: PaneNode = { kind: 'split', direction: 'horizontal', children: [leaf('a'), leaf('b')], sizes: [18, 82] }
    expect(clampDividerDelta(tree, [], 0, -5, MIN)).toBe(0)
    expect(clampDividerDelta(tree, [], 0, 10, MIN)).toBe(10)
    const nested: PaneNode = { kind: 'split', direction: 'vertical', children: [leaf('x'), { kind: 'split', direction: 'horizontal', children: [leaf('a'), leaf('b')], sizes: [50, 50] }] }
    expect(clampDividerDelta(nested, [1], 0, -45, MIN)).toBe(-26)
    // An unknown path or a missing size leaves the move as it was.
    expect(clampDividerDelta(nested, [0], 0, -45, MIN)).toBe(-45)
    expect(clampDividerDelta(tree, [], 0, -45, { splitPx: 0, minPanePx: 240 })).toBe(-45)
  })
})
