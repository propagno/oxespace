import { useCallback, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactElement, type UIEvent } from 'react'
import { useTreeKeyboard } from '../../hooks/useTreeKeyboard'
import { treeWindow, visibleTreeRows, type ChangeTreeNode, type ChangeTreeRow } from './changesModel'

/**
 * Above this many rows on screen the tree mounts only the rows in view (OXE-509): on the heavy repository (400 changed
 * files, 452 rows, ~2,700 elements) mounting every row cost ~100 ms of layout and script on Windows between the summary
 * arriving and the first file showing. At or below it every row is in the DOM, nested as before.
 */
export const VIRTUAL_TREE_MIN_ROWS = 120
/** Rows mounted above and below the viewport, so arrow keys and short scrolls never meet an empty edge. */
const OVERSCAN = 12
/** `.changes-tree-row` height in ChangesPanel.css; the mounted rows are measured, this is only the first guess. */
const ROW_GUESS = 28

/** Where a row sits in a windowed tree, since its siblings may not be mounted. */
export interface RowPlace { index: number; posinset: number; setsize: number }

/** Draws one row's treeitem (the button); the tree supplies the list items around it. */
export type RenderTreeRow = (node: ChangeTreeNode, depth: number, open: boolean, place?: RowPlace) => ReactElement

const rowKey = (row: ChangeTreeRow): string => `${row.node.kind}:${row.node.path}`

function NestedNode({ node, depth, collapsed, renderRow }: { node: ChangeTreeNode; depth: number; collapsed: Set<string>; renderRow: RenderTreeRow }): ReactElement {
  if (node.kind === 'file') return <li role="none">{renderRow(node, depth, false)}</li>
  const open = !collapsed.has(node.path)
  return <li role="none">
    {renderRow(node, depth, open)}
    {open && <ul role="none">{node.children.map(child => <NestedNode key={`${child.kind}:${child.path}`} node={child} depth={depth + 1} collapsed={collapsed} renderRow={renderRow} />)}</ul>}
  </li>
}

/** The target row of a navigation key in the windowed tree, from the rows model (the row may not be mounted). */
function keyTarget(rows: ChangeTreeRow[], index: number, key: string): number | null {
  const row = rows[index]
  if (!row) return null
  switch (key) {
    case 'ArrowDown': return index + 1 < rows.length ? index + 1 : null
    case 'ArrowUp': return index > 0 ? index - 1 : null
    case 'Home': return 0
    case 'End': return rows.length - 1
    case 'ArrowRight': return row.open && rows[index + 1]?.depth === row.depth + 1 ? index + 1 : null
    case 'ArrowLeft':
      if (row.open) return null
      for (let i = index - 1; i >= 0; i--) if (rows[i].depth < row.depth) return i
      return null
    default: return null
  }
}

/**
 * The changed-files tree. Keyboard (WAI-ARIA tree pattern), roving tab stop and selection come from useTreeKeyboard
 * on the DOM, as before. When the tree is windowed, the moves that may leave the mounted rows (↑ ↓ Home End, → into a
 * folder, ← to the parent) are resolved on the rows model, and the target row is scrolled in and mounted before it
 * takes focus. The selected and the focused row stay mounted wherever they are.
 */
export function ChangesTree({ tree, collapsed, selected, label, renderRow }: {
  tree: ChangeTreeNode[]; collapsed: Set<string>; selected: string | null; label: string; renderRow: RenderTreeRow
}): ReactElement {
  const nav = useTreeKeyboard<HTMLUListElement>()
  const rows = useMemo(() => visibleTreeRows(tree, collapsed), [tree, collapsed])
  const windowed = rows.length > VIRTUAL_TREE_MIN_ROWS
  const list = useRef<HTMLUListElement | null>(null)
  const navRef = nav.ref
  const setList = useCallback((node: HTMLUListElement | null) => { list.current = node; navRef(node) }, [navRef])
  const [scrollTop, setScrollTop] = useState(0)
  // Before the first layout the viewport is unknown: guess the window's height, which is never shorter.
  const [viewport, setViewport] = useState(() => (typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 800))
  const [rowHeight, setRowHeight] = useState(ROW_GUESS)
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const pendingFocus = useRef<number | null>(null)

  // The viewport's height, and the real row height once a row is mounted.
  useLayoutEffect(() => {
    const element = list.current
    if (!windowed || !element) return
    const measure = (): void => {
      if (element.clientHeight > 0) setViewport(element.clientHeight)
      const height = element.querySelector<HTMLElement>('[role="treeitem"]')?.getBoundingClientRect().height ?? 0
      if (height > 0) setRowHeight(current => Math.abs(current - height) > 0.5 ? height : current)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [windowed])

  // A row asked for by the keyboard takes focus once it is mounted.
  useLayoutEffect(() => {
    if (pendingFocus.current === null) return
    const row = list.current?.querySelector<HTMLElement>(`[data-row-index="${pendingFocus.current}"]`)
    if (!row) return
    pendingFocus.current = null
    row.focus()
  })

  /** Scrolls row `index` into the viewport and mounts it now, without waiting for the scroll event. */
  const reveal = (index: number): void => {
    const element = list.current
    if (!element) return
    const top = index * rowHeight
    const height = element.clientHeight > 0 ? element.clientHeight : viewport
    let next = element.scrollTop
    if (top < next) next = top
    else if (top + rowHeight > next + height) next = top + rowHeight - height
    if (next !== element.scrollTop) element.scrollTop = next
    // Without layout (jsdom) the element keeps 0; the window still follows the target.
    setScrollTop(element.scrollTop > 0 || next === 0 ? element.scrollTop : next)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>): void => {
    const target = event.target as HTMLElement
    if (windowed && !event.altKey && !event.ctrlKey && !event.metaKey && target.getAttribute('role') === 'treeitem') {
      const index = Number(target.dataset.rowIndex)
      const to = Number.isInteger(index) ? keyTarget(rows, index, event.key) : null
      if (to !== null) {
        event.preventDefault()
        const mounted = list.current?.querySelector<HTMLElement>(`[data-row-index="${to}"]`)
        if (mounted) { mounted.focus(); return }
        pendingFocus.current = to
        reveal(to)
        return
      }
    }
    nav.onKeyDown(event)
  }

  if (!windowed) {
    return <ul className="changes-tree" role="tree" aria-label={label} ref={setList} onKeyDown={onKeyDown}>
      {tree.map(node => <NestedNode key={`${node.kind}:${node.path}`} node={node} depth={0} collapsed={collapsed} renderRow={renderRow} />)}
    </ul>
  }

  // The rows in view, plus the selected and the focused row wherever they are: the selected row is the tree's tab
  // stop, and the focused one must keep focus when the wheel scrolls it away. The gaps are empty spacers, so the
  // scroll height stays the whole tree's.
  const { start, end } = treeWindow(rows.length, rowHeight, scrollTop, viewport, OVERSCAN)
  const mounted: number[] = []
  for (let index = start; index < end; index++) mounted.push(index)
  const pinned = [rows.findIndex(row => row.node.kind === 'file' && row.node.path === selected), focusKey ? rows.findIndex(row => rowKey(row) === focusKey) : -1]
  for (const index of pinned) if (index >= 0 && (index < start || index >= end) && !mounted.includes(index)) mounted.push(index)
  mounted.sort((a, b) => a - b)
  const items: ReactElement[] = []
  let cursor = 0
  for (const index of mounted) {
    if (index > cursor) items.push(<li role="none" aria-hidden="true" key={`gap:${cursor}`} style={{ height: (index - cursor) * rowHeight }} />)
    const row = rows[index]
    items.push(<li role="none" key={rowKey(row)}>{renderRow(row.node, row.depth, row.open, { index, posinset: row.posinset, setsize: row.setsize })}</li>)
    cursor = index + 1
  }
  if (cursor < rows.length) items.push(<li role="none" aria-hidden="true" key={`gap:${cursor}`} style={{ height: (rows.length - cursor) * rowHeight }} />)

  const onFocus = (event: FocusEvent<HTMLUListElement>): void => {
    const index = Number((event.target as HTMLElement).dataset.rowIndex)
    if (Number.isInteger(index) && rows[index]) setFocusKey(rowKey(rows[index]))
  }
  // Re-render only when the first row in view changes, not on every scrolled pixel.
  const onScroll = (event: UIEvent<HTMLUListElement>): void => {
    const top = event.currentTarget.scrollTop
    setScrollTop(current => Math.floor(current / rowHeight) === Math.floor(top / rowHeight) ? current : top)
  }

  return <ul className="changes-tree" role="tree" aria-label={label} ref={setList} onKeyDown={onKeyDown} onFocus={onFocus} onScroll={onScroll}>
    {items}
  </ul>
}
