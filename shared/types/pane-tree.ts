// F2 · recursive split-tree layout (any pane splits, either way).
// Replaces the fixed row×column grid with an arbitrary binary split tree whose
// leaves reference pane records by id. `direction` is the layout axis:
// 'horizontal' = side-by-side, 'vertical' = stacked.
//
// The renderer positions leaves via absolute CSS rects from `computeLayout`
// (not by nesting React), so a pane's React identity is stable across splits and
// resizes — its terminal never remounts.

export type SplitDirection = 'horizontal' | 'vertical'

export interface PaneLeaf {
  kind: 'leaf'
  paneId: string
}

export interface PaneSplit {
  kind: 'split'
  direction: SplitDirection
  children: PaneNode[]
  /** Child sizes in percent (sum ~100). Omitted ⇒ equal split. */
  sizes?: number[]
}

export type PaneNode = PaneLeaf | PaneSplit

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

export interface LeafRect extends Rect {
  paneId: string
}

export interface ResizeHandle extends Rect {
  /** Child indices from the root down to the split node this handle resizes. */
  path: number[]
  /** The handle sits between children `index` and `index + 1`. */
  index: number
  direction: SplitDirection
  /** The split's size (percent of container) along its axis — converts a pixel
   *  drag into a percent delta relative to this split. */
  extent: number
}

const MIN_SIZE_PCT = 6

/** Validate persisted input before geometry uses it. Reject duplicate leaves and unsafe sizes. */
export function isValidPaneTree(value: unknown): value is PaneNode {
  const ids = new Set<string>()
  const visit = (input: unknown, depth: number): boolean => {
    if (!input || typeof input !== 'object' || depth > 64) return false
    const n = input as PaneNode
    if (n.kind === 'leaf') {
      if (typeof n.paneId !== 'string' || !n.paneId || ids.has(n.paneId)) return false
      ids.add(n.paneId); return true
    }
    return n.kind === 'split' && ['horizontal', 'vertical'].includes(n.direction) && Array.isArray(n.children) && n.children.length > 0 &&
      (n.sizes === undefined || (Array.isArray(n.sizes) && n.sizes.length === n.children.length && n.sizes.every(s => Number.isFinite(s) && s > 0))) &&
      n.children.every(child => visit(child, depth + 1))
  }
  return visit(value, 0)
}

export function balanceTree(node: PaneNode | null): PaneNode | null {
  if (!node || node.kind === 'leaf') return node
  return { ...node, sizes: node.children.map(() => 100 / node.children.length), children: node.children.map(child => balanceTree(child)!) }
}

export function isLeaf(node: PaneNode): node is PaneLeaf {
  return node.kind === 'leaf'
}

/** All pane ids referenced by the tree, in visual (depth-first) order. */
export function collectPaneIds(node: PaneNode | null): string[] {
  if (!node) return []
  if (node.kind === 'leaf') return [node.paneId]
  return node.children.flatMap(collectPaneIds)
}

function resolveSizes(sizes: number[] | undefined, n: number): number[] {
  if (sizes && sizes.length === n) {
    const total = sizes.reduce((a, b) => a + b, 0)
    if (total > 0) return sizes.map((s) => (s / total) * 100)
  }
  return Array.from({ length: n }, () => 100 / n)
}

/** Collapse degenerate splits (0/1 child) and flatten same-direction nesting,
 *  preserving child proportions. Keeps the tree minimal after edits. */
export function normalize(node: PaneNode | null): PaneNode | null {
  if (!node || node.kind === 'leaf') return node
  const parentSizes = resolveSizes(node.sizes, node.children.length)
  const outChildren: PaneNode[] = []
  const outSizes: number[] = []
  node.children.forEach((child, i) => {
    const nc = normalize(child)
    if (!nc) return
    const share = parentSizes[i]
    if (nc.kind === 'split' && nc.direction === node.direction) {
      const childSizes = resolveSizes(nc.sizes, nc.children.length)
      nc.children.forEach((gc, j) => {
        outChildren.push(gc)
        outSizes.push((share * childSizes[j]) / 100)
      })
    } else {
      outChildren.push(nc)
      outSizes.push(share)
    }
  })
  if (outChildren.length === 0) return null
  if (outChildren.length === 1) return outChildren[0]
  const total = outSizes.reduce((a, b) => a + b, 0) || 1
  return { kind: 'split', direction: node.direction, children: outChildren, sizes: outSizes.map((s) => (s / total) * 100) }
}

/** Build an initial tree from grid-positioned panes: rows stacked vertically,
 *  each row's panes side-by-side (equal sizes). Preserves existing workspaces. */
export function buildTreeFromPanes(
  panes: Array<{ id: string; rowIndex: number; columnIndex: number }>
): PaneNode | null {
  if (panes.length === 0) return null
  const rows = [...new Set(panes.map((p) => p.rowIndex))].sort((a, b) => a - b)
  const rowNodes: PaneNode[] = rows.map((row) => {
    const cols = panes
      .filter((p) => p.rowIndex === row)
      .sort((a, b) => a.columnIndex - b.columnIndex)
      .map((p): PaneLeaf => ({ kind: 'leaf', paneId: p.id }))
    return cols.length === 1 ? cols[0] : { kind: 'split', direction: 'horizontal', children: cols }
  })
  const tree: PaneNode = rowNodes.length === 1 ? rowNodes[0] : { kind: 'split', direction: 'vertical', children: rowNodes }
  return normalize(tree)
}

/** Replace the leaf for `targetPaneId` with a split of [target, new] (50/50). */
export function splitLeaf(
  node: PaneNode | null,
  targetPaneId: string,
  newPaneId: string,
  direction: SplitDirection,
  after = true
): PaneNode | null {
  if (!node) return node
  if (node.kind === 'leaf') {
    if (node.paneId !== targetPaneId) return node
    const target: PaneLeaf = { kind: 'leaf', paneId: targetPaneId }
    const added: PaneLeaf = { kind: 'leaf', paneId: newPaneId }
    return { kind: 'split', direction, children: after ? [target, added] : [added, target], sizes: [50, 50] }
  }
  return {
    kind: 'split',
    direction: node.direction,
    sizes: node.sizes,
    children: node.children.map((c) => splitLeaf(c, targetPaneId, newPaneId, direction, after) as PaneNode)
  }
}

/** Remove a leaf, preserving remaining proportions and untouched subtrees. */
export function removeLeaf(node: PaneNode | null, paneId: string): PaneNode | null {
  if (!node) return null
  if (node.kind === 'leaf') return node.paneId === paneId ? null : node
  if (!collectPaneIds(node).includes(paneId)) return node
  const sizes = resolveSizes(node.sizes, node.children.length)
  const remaining = node.children.map((c, i) => ({ node: removeLeaf(c, paneId), size: sizes[i] })).filter(c => c.node !== null)
  return normalize({ kind: 'split', direction: node.direction, children: remaining.map(c => c.node!), sizes: remaining.map(c => c.size) })
}

/** Drag-to-split: detach `paneId` and re-insert it beside `targetPaneId` along
 *  `direction` (`after` = right/bottom half). No-op when the move is degenerate
 *  (same pane, missing ids, or the tree would lose panes). */
export function moveLeaf(
  node: PaneNode | null,
  paneId: string,
  targetPaneId: string,
  direction: SplitDirection,
  after = true
): PaneNode | null {
  if (!node || paneId === targetPaneId) return node
  const ids = collectPaneIds(node)
  if (!ids.includes(paneId) || !ids.includes(targetPaneId)) return node
  const without = removeLeaf(node, paneId)
  if (!without) return node
  return normalize(splitLeaf(without, targetPaneId, paneId, direction, after))
}

/**
 * A pane the person split from `targetPaneId` that the tree already holds: `sync` put it beside its origin, in a
 * direction chosen by the pane's shape, before the split itself arrived. It goes where the person asked, and the two
 * share the space the origin had. `moveLeaf` would not do: it removes the pane first and spreads its share over the
 * whole row, so the origin kept a third of the row instead of its half and the neighbour grew.
 */
export function placeSplit(
  node: PaneNode | null,
  targetPaneId: string,
  newPaneId: string,
  direction: SplitDirection
): PaneNode | null {
  if (!node || targetPaneId === newPaneId) return node
  const ids = collectPaneIds(node)
  if (!ids.includes(targetPaneId) || !ids.includes(newPaneId)) return node
  const without = returnShare(node, newPaneId, targetPaneId)
  if (!without) return node
  return normalize(splitLeaf(without, targetPaneId, newPaneId, direction))
}

/** Removes `paneId`; when `heirPaneId` sits beside it in the same split, the heir gets its share, otherwise the proportions are kept. */
function returnShare(node: PaneNode | null, paneId: string, heirPaneId: string): PaneNode | null {
  if (!node) return null
  if (node.kind === 'leaf') return node.paneId === paneId ? null : node
  if (!collectPaneIds(node).includes(paneId)) return node
  const sizes = resolveSizes(node.sizes, node.children.length)
  const at = node.children.findIndex(child => child.kind === 'leaf' && child.paneId === paneId)
  const heir = node.children.findIndex(child => child.kind === 'leaf' && child.paneId === heirPaneId)
  if (at >= 0 && heir >= 0) sizes[heir] += sizes[at]
  const remaining = node.children.map((child, i) => ({ node: returnShare(child, paneId, heirPaneId), size: sizes[i] })).filter(child => child.node !== null)
  return normalize({ kind: 'split', direction: node.direction, children: remaining.map(child => child.node!), sizes: remaining.map(child => child.size) })
}

/** OXE-566 · The pixels a divider drag must leave each side: the split's own size along its axis and one pane's minimum. */
export interface SplitMinimum { splitPx: number; minPanePx: number }

/** How many panes sit side by side along `direction` inside `node` (each needs the minimum). */
function panesAlong(node: PaneNode, direction: SplitDirection): number {
  if (node.kind === 'leaf') return 1
  const counts = node.children.map(child => panesAlong(child, direction))
  return node.direction === direction ? counts.reduce((sum, n) => sum + n, 0) : Math.max(...counts)
}

/** Adjust the boundary between children `index`/`index+1` of the split at `path`
 *  by `deltaPct` (percent of that split's extent), clamped to MIN_SIZE_PCT and, with `minimum`, to the pane minimum in
 *  pixels (a side already under it is never made smaller, and never forced bigger). */
export function resizeSplit(
  node: PaneNode | null,
  path: number[],
  index: number,
  deltaPct: number,
  minimum?: SplitMinimum
): PaneNode | null {
  if (!node || node.kind === 'leaf') return node
  if (!Number.isFinite(deltaPct) || !Number.isInteger(index) || index < 0) return node
  if (path.length === 0) {
    if (index >= node.children.length - 1) return node
    const sizes = resolveSizes(node.sizes, node.children.length).slice()
    const floor = (i: number): number => {
      if (!minimum || !(minimum.splitPx > 0) || !(minimum.minPanePx > 0)) return MIN_SIZE_PCT
      const wanted = (minimum.minPanePx * panesAlong(node.children[i], node.direction) * 100) / minimum.splitPx
      return Math.max(MIN_SIZE_PCT, Math.min(wanted, sizes[i]))
    }
    const minA = floor(index), minB = floor(index + 1)
    let a = sizes[index] + deltaPct
    let b = sizes[index + 1] - deltaPct
    if (a < minA) { b -= minA - a; a = minA }
    if (b < minB) { a -= minB - b; b = minB }
    if (a < minA) return node
    sizes[index] = a
    sizes[index + 1] = b
    return { ...node, sizes }
  }
  const [head, ...rest] = path
  return {
    ...node,
    children: node.children.map((c, i) => (i === head ? (resizeSplit(c, rest, index, deltaPct, minimum) as PaneNode) : c))
  }
}

/**
 * The rows and columns the panes form, when they form a full grid (every row crosses every column, whatever the sizes).
 * Null for anything else: a pane split on its own, or panes spanning rows or columns.
 */
export function gridShape(node: PaneNode | null): { rows: number; columns: number } | null {
  if (!node) return null
  if (node.kind === 'leaf') return { rows: 1, columns: 1 }
  const shape = (along: number, across: number): { rows: number; columns: number } =>
    node.direction === 'horizontal' ? { rows: across, columns: along } : { rows: along, columns: across }
  // Each child is one line of the grid: a single pane, or panes split the other way.
  const lines = node.children.map(child => child.kind === 'leaf'
    ? 1
    : child.direction !== node.direction && child.children.every(isLeaf) ? child.children.length : null)
  const [first] = lines
  if (first !== null && lines.every(line => line === first)) return shape(node.children.length, first)
  // Nested another way (a preset applied over splits leaves columns inside halves), the panes can still line up as a
  // grid: every left edge crosses every top edge exactly once.
  const { rects } = computeLayout(node)
  const edge = (value: number): number => Math.round(value * 100) / 100
  const lefts = new Set(rects.map(rect => edge(rect.left)))
  const tops = new Set(rects.map(rect => edge(rect.top)))
  if (lefts.size * tops.size !== rects.length) return null
  const cells = new Set(rects.map(rect => `${edge(rect.left)}:${edge(rect.top)}`))
  return cells.size === rects.length ? { rows: tops.size, columns: lefts.size } : null
}

/** Compute absolute rects (percent of container) for every leaf, plus the
 *  resize handles at split boundaries. Drives the flat-list renderer. */
export function computeLayout(node: PaneNode | null): { rects: LeafRect[]; handles: ResizeHandle[] } {
  const rects: LeafRect[] = []
  const handles: ResizeHandle[] = []
  const walk = (n: PaneNode, rect: Rect, path: number[]): void => {
    if (n.kind === 'leaf') {
      rects.push({ paneId: n.paneId, ...rect })
      return
    }
    const sizes = resolveSizes(n.sizes, n.children.length)
    let offset = 0
    n.children.forEach((child, i) => {
      const frac = sizes[i] / 100
      const childRect: Rect =
        n.direction === 'horizontal'
          ? { left: rect.left + offset * rect.width, top: rect.top, width: frac * rect.width, height: rect.height }
          : { left: rect.left, top: rect.top + offset * rect.height, width: rect.width, height: frac * rect.height }
      walk(child, childRect, [...path, i])
      if (i < n.children.length - 1) {
        const boundary = offset + frac
        handles.push(
          n.direction === 'horizontal'
            ? { path, index: i, direction: n.direction, extent: rect.width, left: rect.left + boundary * rect.width, top: rect.top, width: 0, height: rect.height }
            : { path, index: i, direction: n.direction, extent: rect.height, left: rect.left, top: rect.top + boundary * rect.height, width: rect.width, height: 0 }
        )
      }
      offset += frac
    })
  }
  if (node) walk(node, { left: 0, top: 0, width: 100, height: 100 }, [])
  return { rects, handles }
}
