/**
 * OXE-566 · Splitting refuses a pane under 240 × 120 px (splitRoom.ts), but a divider drag could squeeze one to 138 px.
 * The divider's delta is clamped here, in the grid's chunk, so each side keeps the minimum; a side already under it is
 * never made smaller, nor forced bigger.
 */
import type { PaneNode, SplitDirection } from '../../../shared/types/pane-tree'
import { MIN_PANE_HEIGHT_PX, MIN_PANE_WIDTH_PX } from './splitRoom'

/** The most a pane's slot loses to its gutters (outer gutter + half gap, --space-2 = 8 px), added to the minimum. */
const PANE_GUTTER_PX = 12

/** The pixels a divider must leave each side: the split's size along its axis and one pane's minimum. */
export interface SplitMinimum { splitPx: number; minPanePx: number }

/** The minimum for a divider of a split `extent` percent of a container `containerPx` long on the divider's axis. */
export function splitMinimum(direction: SplitDirection, containerPx: number, extent: number): SplitMinimum {
  return { splitPx: (containerPx * extent) / 100, minPanePx: (direction === 'horizontal' ? MIN_PANE_WIDTH_PX : MIN_PANE_HEIGHT_PX) + PANE_GUTTER_PX }
}

/** How many panes sit side by side along `direction` inside `node` (each needs the minimum). */
function panesAlong(node: PaneNode, direction: SplitDirection): number {
  if (node.kind === 'leaf') return 1
  const counts = node.children.map(child => panesAlong(child, direction))
  return node.direction === direction ? counts.reduce((sum, n) => sum + n, 0) : Math.max(...counts)
}

function splitAt(node: PaneNode | null, path: readonly number[]): Extract<PaneNode, { kind: 'split' }> | null {
  let current = node
  for (const index of path) current = current?.kind === 'split' ? current.children[index] ?? null : null
  return current?.kind === 'split' ? current : null
}

/** The share each child has, in percent, as the layout reads `sizes` (missing or mismatched: equal shares). */
function shares(node: Extract<PaneNode, { kind: 'split' }>): number[] {
  const n = node.children.length
  const total = node.sizes?.length === n ? node.sizes.reduce((a, b) => a + b, 0) : 0
  return total > 0 ? node.sizes!.map(size => (size / total) * 100) : Array.from({ length: n }, () => 100 / n)
}

/** `deltaPct` for the divider between children `index` and `index + 1` of the split at `path`, clamped to the minimum. */
export function clampDividerDelta(tree: PaneNode | null, path: readonly number[], index: number, deltaPct: number, minimum: SplitMinimum): number {
  const split = splitAt(tree, path)
  if (!split || index < 0 || index >= split.children.length - 1 || !(minimum.splitPx > 0) || !Number.isFinite(deltaPct)) return deltaPct
  const sizes = shares(split)
  const floor = (i: number): number => Math.min((minimum.minPanePx * panesAlong(split.children[i], split.direction) * 100) / minimum.splitPx, sizes[i])
  // Growing side `index` shrinks `index + 1`, and the other way round: never below its floor.
  if (deltaPct > 0) return Math.max(0, Math.min(deltaPct, sizes[index + 1] - floor(index + 1)))
  return Math.min(0, Math.max(deltaPct, floor(index) - sizes[index]))
}
