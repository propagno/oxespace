import { describe, expect, test } from 'vitest'
import { resizeSplit, type PaneNode } from '../../shared/types/pane-tree'

/**
 * OXE-566 · Splitting refuses a pane under 240 × 120 px, but dragging the divider could leave one at 138 px (QA-Code
 * run 46297687115, 042-dark-wide_J4-drag-splitter--220.png). A divider now keeps each side at the minimum.
 */
const leaf = (paneId: string): PaneNode => ({ kind: 'leaf', paneId })
const sizes = (node: PaneNode | null): number[] => (node as { sizes: number[] }).sizes

describe('OXE-566 · a divider respects the split minimum', () => {
  test('dragging past the limit stops each pane at 240 px', () => {
    const tree: PaneNode = { kind: 'split', direction: 'horizontal', children: [leaf('a'), leaf('b')], sizes: [50, 50] }
    const minimum = { splitPx: 1000, minPanePx: 240 }
    expect(sizes(resizeSplit(tree, [], 0, -40, minimum))).toEqual([24, 76])
    expect(sizes(resizeSplit(tree, [], 0, 40, minimum))).toEqual([76, 24])
    // Without a minimum the old 6% floor still applies (61 px of 1000).
    expect(sizes(resizeSplit(tree, [], 0, -60))).toEqual([6, 94])
  })

  test('a side holding a split along the same axis needs room for each of its panes', () => {
    const tree: PaneNode = {
      kind: 'split', direction: 'horizontal', sizes: [60, 40],
      children: [{ kind: 'split', direction: 'vertical', children: [leaf('a'), leaf('b')] }, { kind: 'split', direction: 'horizontal', children: [leaf('c'), leaf('d')] }]
    }
    // The right side has two panes side by side: it keeps 2 × 240 px of 1200.
    expect(sizes(resizeSplit(tree, [], 0, 30, { splitPx: 1200, minPanePx: 240 }))).toEqual([60, 40])
    expect(sizes(resizeSplit(tree, [], 0, -50, { splitPx: 1200, minPanePx: 240 }))).toEqual([20, 80])
  })

  test('a pane already under the minimum is never made smaller, nor forced bigger', () => {
    const tree: PaneNode = { kind: 'split', direction: 'horizontal', children: [leaf('a'), leaf('b')], sizes: [18, 82] }
    const minimum = { splitPx: 1000, minPanePx: 240 }
    expect(sizes(resizeSplit(tree, [], 0, -5, minimum))).toEqual([18, 82])
    expect(sizes(resizeSplit(tree, [], 0, 10, minimum))).toEqual([28, 72])
  })
})
