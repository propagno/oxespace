import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUpDown, Columns3, Copy, Eye, FileJson, Pin, X } from 'lucide-react'
import { SQL_NULL, displayCell as plainCell, formatRows, normalizeRange, sliceRange, type CellRange, type CopyFormat } from './grid-format'
import { EMPTY_FILTER, autoColumnWidth, isFiltering, pinColumns, pinOffsets, viewOrder, type GridFilter } from './grid-model'
import { copyText } from './catalog'
import { Select } from '../../ui/Field'
import { AnchoredMenu, Button, type MenuEntry } from '../../ui'

// The formatters live in grid-format.ts; these stay importable from here.
export { displayCell, toCsv, toJsonRows, sortedOrder } from './grid-format'

const ROW_HEIGHT = 26
const OVERSCAN = 8
const MIN_WIDTH = 48
const MAX_WIDTH = 4096
const PAGE_ROWS = 12
const INDEX_WIDTH = 56

interface Position { row: number; column: number }

const NUMERIC_TYPE = /^(int[248]?|int32|int64|integer|tinyint|smallint|mediumint|bigint|serial[248]?|smallserial|bigserial|float[48]?|double|real|numeric|decimal|money|number|long|oid)\b/i

/** A column is numeric by its type, or (without a known numeric type) when its first loaded value is a number. */
function isNumericColumn(type: string | undefined, rows: unknown[][], index: number): boolean {
  if (type && NUMERIC_TYPE.test(type)) return true
  const sample = rows.slice(0, 50).map(row => row[index]).find(value => value !== null && value !== undefined)
  return typeof sample === 'number'
}

/** OXE-351: above this many rows the filter waits for a pause in typing; below it, filtering every cell is instant. */
const FILTER_PAUSE_ROWS = 5_000
const FILTER_PAUSE_MS = 150

/** A real NULL and the text "NULL" must not look alike. */
function shown(value: unknown): string {
  if (value === null || value === undefined) return SQL_NULL
  return value === SQL_NULL ? `"${SQL_NULL}"` : plainCell(value)
}

export interface GridSort { column: number; direction: 'asc' | 'desc' }

/**
 * A windowed table: only the rows in view are rendered, so a 10 000-row result costs the same as a
 * 40-row one. Row height is fixed for that reason.
 *
 * Keyboard: arrows, Home/End, PageUp/PageDown, Ctrl+Home/End move the active cell; Shift extends the
 * selection; Ctrl+A selects everything; Ctrl+C copies the selection (tab-separated, ready for a
 * spreadsheet); Enter opens the row; Escape clears. Dragging selects a block.
 *
 * Sorting: with `onSort` the server orders the rows (the grid shows the order it was given);
 * without it the loaded rows are sorted in place.
 *
 * Filtering and pinning work on the rows already loaded and never run the query again: a filter keeps the
 * rows whose text contains what was typed (in one column, or in any), and a pinned column sticks to the left.
 */
export function ResultGrid({ columns, types, rows, onCopy, onSelect, selected, onOpenCell, onSort, sort: controlledSort, tableName, label: labelProp }: {
  columns: string[]; types?: string[]; rows: unknown[][]; onCopy?: (text: string, format?: CopyFormat) => void
  /** Called with the original row index when a row is opened (click on its number, or Enter). */
  onSelect?: (index: number) => void
  selected?: number | null
  /** Called when a cell is opened (double-click). */
  onOpenCell?: (cell: { column: string; type?: string; value: unknown; row: number }) => void
  onSort?: (sort: GridSort | null) => void
  sort?: GridSort | null
  /** Quoted table name used by "Copy as INSERT". */
  tableName?: string
  label?: string
}): ReactElement {
  const { t } = useTranslation('oxequery')
  const label = labelProp ?? t('grid.label')
  const gridId = useId()
  const scroller = useRef<HTMLDivElement | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [height, setHeight] = useState(360)
  // OXE-351: a scroll is applied once per animation frame; a resize in progress is ended with the grid.
  const scrollFrame = useRef<number | null>(null)
  const endResize = useRef<(() => void) | null>(null)
  useEffect(() => () => {
    if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current)
    endResize.current?.()
  }, [])
  // The grid's height, measured when it mounts and whenever it is resized, instead of on every render.
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return
    const measure = (): void => { if (element.clientHeight) setHeight(element.clientHeight) }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const [localSort, setLocalSort] = useState<GridSort | null>(null)
  const sort = controlledSort !== undefined ? controlledSort : localSort
  const [overrides, setOverrides] = useState<Record<number, number>>({})
  const [hidden, setHidden] = useState<Set<number>>(new Set())
  const [pinned, setPinned] = useState<Set<number>>(new Set())
  const [filter, setFilter] = useState<GridFilter>(EMPTY_FILTER)
  const [filterColumn, setFilterColumn] = useState(-1)
  const [anchor, setAnchor] = useState<Position | null>(null)
  const [focus, setFocus] = useState<Position | null>(null)
  const dragging = useRef(false)

  // A different result starts with a clean slate: widths, hidden columns and selection belong to it. Reset while
  // rendering the new result (OXE-322), not in an effect after it painted with the old result's state.
  const identity = columns.join('\u0000')
  // OXE-351: on a large result the filter applies after a pause in typing (every keystroke would filter every cell);
  // a small one filters at once. A pending pause goes with the result it was typed for.
  const [pausedFilter, setPausedFilter] = useState<GridFilter>(EMPTY_FILTER)
  const filterPause = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (filterPause.current !== null) clearTimeout(filterPause.current) }, [identity])
  const [shownIdentity, setShownIdentity] = useState(identity)
  if (shownIdentity !== identity) {
    setShownIdentity(identity)
    setOverrides({}); setHidden(new Set()); setPinned(new Set()); setFilter(EMPTY_FILTER); setPausedFilter(EMPTY_FILTER); setFilterColumn(-1); setAnchor(null); setFocus(null)
  }

  const visible = useMemo(() => pinColumns(columns.map((_, index) => index).filter(index => !hidden.has(index)), pinned), [columns, hidden, pinned])
  const autoWidths = useMemo(() => columns.map((name, index) => {
    const sample = rows.slice(0, 50).reduce((longest, row) => Math.max(longest, shown(row[index]).length), 0)
    return autoColumnWidth(name, types?.[index], sample)
  }), [columns, rows, types])
  const baseWidth = useCallback((index: number): number => overrides[index] ?? autoWidths[index], [overrides, autoWidths])
  // Every column keeps its own width: the room a narrow result leaves is the header row's background, not the last column's.
  const total = visible.reduce((sum, index) => sum + baseWidth(index), 0) + INDEX_WIDTH
  const numeric = useMemo(() => columns.map((_, index) => isNumericColumn(types?.[index], rows, index)), [columns, rows, types])
  const widthOf = baseWidth
  // The hover actions' width and 4ch of header text, read from the rendered grid so they hold in every density.
  const [room, setRoom] = useState<{ actions: number; name: number } | null>(null)
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || typeof getComputedStyle !== 'function') return
    const style = getComputedStyle(el)
    const control = parseFloat(style.getPropertyValue('--control-sm')) || 24
    const gap = parseFloat(style.getPropertyValue('--space-2')) || 8
    const probe = document.createElement('span')
    probe.textContent = '0000'
    probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap'
    el.querySelector('.oq-grid-header')?.appendChild(probe)
    const name = probe.getBoundingClientRect().width || 32
    probe.remove()
    setRoom({ actions: 2 * control + gap, name })
  }, [])
  // Too narrow for the actions and a readable name: no hover actions there (the header menu has them).
  const narrow = (index: number): boolean => room !== null && widthOf(index) < room.actions + room.name
  const headerOwner = useRef<HTMLElement | null>(null)
  const [headerMenu, setHeaderMenu] = useState<number | null>(null)
  // Where a right click opened the header or cell menu; undefined when the keyboard opened it.
  const [headerPoint, setHeaderPoint] = useState<{ x: number; y: number } | undefined>(undefined)
  const [cellPoint, setCellPoint] = useState<{ x: number; y: number } | undefined>(undefined)
  const [cellMenu, setCellMenu] = useState<{ position: number; columnPosition: number; rowIndex: number; columnIndex: number } | null>(null)
  const copyPlain = (text: string, format?: CopyFormat): void => {
    if (onCopy) onCopy(text, format)
    else void copyText(text, t('contextMenu.copiedName'), t('contextMenu.copiedNameDone'))
  }
  const headerItems = (index: number): MenuEntry[] => {
    const items: MenuEntry[] = [
      { label: t('contextMenu.sortColumn'), icon: <ArrowUpDown size={14} aria-hidden="true" />, onSelect: () => toggleSort(index) },
      { label: t('contextMenu.copyColumnName'), icon: <Copy size={14} aria-hidden="true" />, onSelect: () => copyPlain(columns[index]) },
      { label: t('contextMenu.fitColumnWidth'), icon: <Columns3 size={14} aria-hidden="true" />, onSelect: () => setOverrides(current => { const next = { ...current }; delete next[index]; return next }) },
      { type: 'separator' },
      { label: t(pinned.has(index) ? 'grid.unpin' : 'grid.pin', { name: columns[index] }), icon: <Pin size={14} aria-hidden="true" />, onSelect: () => setPinned(current => { const next = new Set(current); if (!next.delete(index)) next.add(index); return next }) }
    ]
    if (visible.length > 1) items.push({ label: t('grid.hideNamed', { name: columns[index] }), icon: <X size={14} aria-hidden="true" />, onSelect: () => setHidden(current => new Set([...current, index])) })
    return items
  }
  const cellItems = (rowIndex: number, columnIndex: number): MenuEntry[] => {
    const value = rows[rowIndex]?.[columnIndex]
    return [
      { label: t('contextMenu.copyValue'), icon: <Copy size={14} aria-hidden="true" />, onSelect: () => copyPlain(plainCell(value)) },
      { label: t('contextMenu.copyRowJson'), icon: <FileJson size={14} aria-hidden="true" />, onSelect: () => copyPlain(formatRows('json', columns, [rows[rowIndex]], tableName), 'json') },
      {
        label: t('contextMenu.viewDetail'),
        icon: <Eye size={14} aria-hidden="true" />,
        onSelect: () => {
          if (onOpenCell) onOpenCell({ column: columns[columnIndex], ...(types?.[columnIndex] ? { type: types[columnIndex] } : {}), value, row: rowIndex })
          else onSelect?.(rowIndex)
        }
      }
    ]
  }
  const appliedFilter = rows.length > FILTER_PAUSE_ROWS ? pausedFilter : filter
  const order = useMemo(() => viewOrder(rows, appliedFilter, onSort ? null : sort), [rows, appliedFilter, sort, onSort])
  const count = order ? order.length : rows.length
  const pinLeft = useMemo(() => pinOffsets(visible, pinned, widthOf, INDEX_WIDTH), [visible, pinned, widthOf])
  const stickyStyle = (column: number, width: number): CSSProperties => (pinLeft.has(column) ? { width, position: 'sticky', left: pinLeft.get(column) } : { width })

  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN)
  const end = Math.min(count, Math.ceil((scrollTop + height) / ROW_HEIGHT) + OVERSCAN)

  const toggleSort = (column: number): void => {
    const next: GridSort | null = !sort || sort.column !== column ? { column, direction: 'asc' } : sort.direction === 'asc' ? { column, direction: 'desc' } : null
    if (controlledSort === undefined) setLocalSort(next)
    onSort?.(next)
  }

  const range: CellRange | null = anchor && focus ? normalizeRange(anchor, focus) : null
  const inRange = (row: number, column: number): boolean => Boolean(range && row >= range.rowStart && row <= range.rowEnd && column >= range.columnStart && column <= range.columnEnd)

  const copySelection = (format: CopyFormat = 'tsv'): void => {
    if (!range || !onCopy) return
    const cells = sliceRange(columns, rows, { ...range, columnStart: 0, columnEnd: columns.length - 1 }, order)
    // `range` counts visible columns; map them back to the real ones.
    const keep = visible.filter((_, position) => position >= range.columnStart && position <= range.columnEnd)
    onCopy(formatRows(format, keep.map(index => cells.columns[index]), cells.rows.map(row => keep.map(index => row[index])), tableName), format)
  }

  const reveal = (position: Position): void => {
    const element = scroller.current
    if (!element) return
    const top = (position.row + 1) * ROW_HEIGHT
    if (top - ROW_HEIGHT < element.scrollTop) element.scrollTop = top - ROW_HEIGHT
    else if (top + ROW_HEIGHT > element.scrollTop + element.clientHeight) element.scrollTop = top + ROW_HEIGHT - element.clientHeight
  }

  const move = (next: Position, extend: boolean): void => {
    const clamped = { row: Math.max(0, Math.min(count - 1, next.row)), column: Math.max(0, Math.min(visible.length - 1, next.column)) }
    setFocus(clamped)
    if (!extend || !anchor) setAnchor(clamped)
    reveal(clamped)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget || count === 0 || visible.length === 0) return
    const current = focus ?? { row: 0, column: 0 }
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault()
      const rowIndex = order ? order[current.row] : current.row
      const columnIndex = visible[current.column]
      if (rowIndex !== undefined && columnIndex !== undefined) {
        setHeaderMenu(null)
        setCellPoint(undefined); setCellMenu({ position: current.row, columnPosition: current.column, rowIndex, columnIndex })
      }
      return
    }
    const extend = event.shiftKey
    const ctrl = event.ctrlKey || event.metaKey
    const handled = ((): boolean => {
      switch (event.key) {
        case 'ArrowDown': move({ ...current, row: current.row + 1 }, extend); return true
        case 'ArrowUp': move({ ...current, row: current.row - 1 }, extend); return true
        case 'ArrowRight': move({ ...current, column: current.column + 1 }, extend); return true
        case 'ArrowLeft': move({ ...current, column: current.column - 1 }, extend); return true
        case 'PageDown': move({ ...current, row: current.row + PAGE_ROWS }, extend); return true
        case 'PageUp': move({ ...current, row: current.row - PAGE_ROWS }, extend); return true
        case 'Home': move(ctrl ? { row: 0, column: 0 } : { ...current, column: 0 }, extend); return true
        case 'End': move(ctrl ? { row: count - 1, column: visible.length - 1 } : { ...current, column: visible.length - 1 }, extend); return true
        case 'Escape': setAnchor(null); setFocus(null); return true
        case 'Enter': onSelect?.(order ? order[current.row] : current.row); return true
        default: break
      }
      if (ctrl && event.key.toLowerCase() === 'a') { setAnchor({ row: 0, column: 0 }); setFocus({ row: count - 1, column: visible.length - 1 }); return true }
      if (ctrl && event.key.toLowerCase() === 'c') { copySelection(); return true }
      return false
    })()
    if (handled) event.preventDefault()
  }

  const startDrag = (position: Position, event: MouseEvent): void => {
    if (event.button !== 0) return
    dragging.current = true
    if (event.shiftKey && anchor) setFocus(position)
    else { setAnchor(position); setFocus(position) }
    scroller.current?.focus({ preventScroll: true })
  }
  useEffect(() => {
    const stop = (): void => { dragging.current = false }
    window.addEventListener('mouseup', stop)
    return () => window.removeEventListener('mouseup', stop)
  }, [])

  const beginResize = (index: number, event: MouseEvent): void => {
    event.stopPropagation(); event.preventDefault()
    const startX = event.clientX
    const startWidth = widthOf(index)
    const onMove = (pointer: globalThis.MouseEvent): void => setOverrides(current => ({ ...current, [index]: Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth + pointer.clientX - startX)) }))
    const onUp = (): void => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); endResize.current = null }
    endResize.current?.()
    endResize.current = onUp
    window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp)
  }

  const activeRow = focus?.row ?? -1
  const filtering = isFiltering(filter)
  // A changed filter starts at the top with nothing selected: reset where the filter changes (OXE-322), not in an
  // effect after the render; the effect below only scrolls the element back up.
  const changeFilter = (next: GridFilter | ((current: GridFilter) => GridFilter)): void => {
    const value = typeof next === 'function' ? next(filter) : next
    setFilter(value); setScrollTop(0); setAnchor(null); setFocus(null)
    if (filterPause.current !== null) clearTimeout(filterPause.current)
    filterPause.current = null
    if (rows.length > FILTER_PAUSE_ROWS) filterPause.current = setTimeout(() => { filterPause.current = null; setPausedFilter(value) }, FILTER_PAUSE_MS)
    else setPausedFilter(value)
  }
  const setFilterText = (text: string): void => changeFilter(current => filterColumn < 0 ? { ...current, text } : { ...current, columns: { ...current.columns, [filterColumn]: text } })
  const filterInput = useRef<HTMLInputElement>(null)
  // Keep criteria from other scopes visible when the user changes the current column.
  const otherFilters = filtering ? [
    { column: -1, name: t('grid.filterAll'), value: filter.text },
    ...Object.entries(filter.columns).map(([id, value]) => ({ column: Number(id), name: columns[Number(id)], value }))
  ].filter(item => item.column !== filterColumn && item.value.trim()) : []
  const filterText = filterColumn < 0 ? filter.text : filter.columns[filterColumn] ?? ''
  useEffect(() => { if (scroller.current) scroller.current.scrollTop = 0 }, [filter])
  return <div className="oq-grid-wrap">
    <div className="oq-grid-filter" role="search" aria-label={t('grid.filterLabel')}>
      <Select className="oq-select" aria-label={t('grid.filterScope')} value={filterColumn} onChange={event => setFilterColumn(Number(event.target.value))}>
        <option value={-1}>{t('grid.filterAll')}</option>{columns.map((name, index) => <option key={`${name}:${index}`} value={index}>{name}</option>)}</Select>
      <input ref={filterInput} type="search" aria-label={t('grid.filterLabel')} placeholder={t('grid.filterPlaceholder')} value={filterText} spellCheck={false} onChange={event => setFilterText(event.target.value)} />
      {filtering && <><small className="oq-muted" role="status">{t('grid.filterCount', { shown: count, total: rows.length })}</small>
        <button type="button" className="oq-icon" aria-label={t('grid.filterClear')} onClick={() => { changeFilter(EMPTY_FILTER); filterInput.current?.focus() }}><X size={12} aria-hidden="true" /></button></>}
      {otherFilters.length > 0 && <div className="oq-grid-criteria">
        {otherFilters.map(({ column, name, value }) => <Button size="sm" variant="ghost" key={column}
          aria-label={t('grid.removeFilterFor', { scope: name })} title={value}
          onClick={() => {
            changeFilter(current => column < 0 ? { ...current, text: '' } : { ...current, columns: { ...current.columns, [column]: '' } })
            filterInput.current?.focus()
          }}>
          <span>{name} · {value}</span><X size={12} aria-hidden="true" />
        </Button>)}
      </div>}
    </div>
    <div className="oq-grid" role="grid" aria-label={label} aria-rowcount={count + 1} aria-colcount={visible.length + 1} aria-multiselectable="true" tabIndex={0}
    aria-activedescendant={focus && focus.row >= start && focus.row < end && focus.column < visible.length ? `${gridId}-cell-${focus.row}-${focus.column}` : undefined} onKeyDown={onKeyDown}
    ref={scroller}
    onScroll={event => {
      const top = event.currentTarget.scrollTop
      if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current)
      scrollFrame.current = requestAnimationFrame(() => { scrollFrame.current = null; setScrollTop(top) })
    }}>
    <div className="oq-grid-inner" style={{ width: total, height: (count + 1) * ROW_HEIGHT }}>
      <div className="oq-grid-header" role="row" style={{ width: total }}>
        <span className="oq-grid-index" role="columnheader">
          {hidden.size > 0 ? <button type="button" className="oq-grid-unhide" title={t('grid.hiddenTitle', { count: hidden.size })} aria-label={t('grid.showHidden', { count: hidden.size })} onClick={() => setHidden(new Set())}>+{hidden.size}</button> : '#'}
        </span>
        {visible.map(index => <span key={`${columns[index]}:${index}`} role="columnheader" className={[pinned.has(index) ? 'is-pinned' : '', numeric[index] ? 'is-number' : ''].filter(Boolean).join(' ') || undefined} style={stickyStyle(index, widthOf(index))}
          title={t('grid.sortTitle', { column: types?.[index] ? `${columns[index]} · ${types[index]}` : columns[index] })}
          aria-sort={sort?.column === index ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'} onClick={() => toggleSort(index)}
          tabIndex={0} aria-haspopup="menu" aria-keyshortcuts="Shift+F10" aria-expanded={headerMenu === index}
          onKeyDown={event => {
            if (event.target !== event.currentTarget) return
            if (event.key === 'Enter') { event.preventDefault(); toggleSort(index); return }
            if (event.key !== ' ' && event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
            event.preventDefault()
            headerOwner.current = event.currentTarget
            const { left, bottom } = event.currentTarget.getBoundingClientRect()
            setCellMenu(null); setHeaderPoint({ x: left, y: bottom }); setHeaderMenu(index)
          }}
          data-narrow={narrow(index) || undefined} onContextMenu={event => { event.preventDefault(); headerOwner.current = event.currentTarget; setCellMenu(null); setHeaderPoint({ x: event.clientX, y: event.clientY }); setHeaderMenu(index) }}>
          <span className="oq-grid-name">{columns[index]}</span>{types?.[index] && <small>{types[index]}</small>}{sort?.column === index && <b aria-hidden="true">{sort.direction === 'asc' ? ' ▲' : ' ▼'}</b>}
          <button type="button" className={`oq-grid-pin${pinned.has(index) ? ' is-on' : ''}`} aria-pressed={pinned.has(index)} aria-label={t(pinned.has(index) ? 'grid.unpin' : 'grid.pin', { name: columns[index] })} title={t('grid.pinTitle')}
            onClick={event => { event.stopPropagation(); setPinned(current => { const next = new Set(current); if (!next.delete(index)) next.add(index); return next }) }}><Pin size={11} aria-hidden="true" /></button>
          {visible.length > 1 && <button type="button" className="oq-grid-hide" aria-label={t('grid.hideNamed', { name: columns[index] })} title={t('grid.hide')}
            onClick={event => { event.stopPropagation(); setHidden(current => new Set([...current, index])) }}>×</button>}
          <i className="oq-grid-resize" role="separator" aria-orientation="vertical" aria-label={t('grid.resize', { name: columns[index] })}
            tabIndex={0} aria-valuenow={widthOf(index)} aria-valuemin={MIN_WIDTH} aria-valuemax={MAX_WIDTH}
            onKeyDown={event => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'Enter'].includes(event.key)) return
              event.preventDefault()
              const next = { ...overrides }
              if (event.key === 'Enter') delete next[index]
              else next[index] = event.key === 'Home' ? MIN_WIDTH : Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, widthOf(index) + (event.key === 'ArrowRight' ? 16 : -16)))
              setOverrides(next)
            }}
            onMouseDown={event => beginResize(index, event)} onClick={event => event.stopPropagation()}
            onDoubleClick={event => { event.stopPropagation(); setOverrides(current => { const next = { ...current }; delete next[index]; return next }) }} />
        </span>)}
        {headerMenu !== null && <AnchoredMenu open point={headerPoint} returnFocus={() => headerOwner.current?.isConnected ? headerOwner.current : scroller.current} onOpenChange={open => { if (!open) setHeaderMenu(null) }} label={t('grid.columnMenu', { name: columns[headerMenu] })} items={headerItems(headerMenu)} />}
      </div>
      {Array.from({ length: Math.max(0, end - start) }, (_, offset) => start + offset).map(position => {
        const index = order ? order[position] : position
        const row = rows[index]
        return <div key={position} className={`oq-grid-row${selected === index ? ' is-selected' : ''}${activeRow === position ? ' is-active' : ''}`} role="row" aria-rowindex={position + 2} style={{ top: (position + 1) * ROW_HEIGHT, width: total }}>
          <span className="oq-grid-index" role="rowheader" title={t('grid.openRow')} onClick={() => onSelect?.(index)}>{index + 1}</span>
          {visible.map((column, columnPosition) => {
            const value = row[column]
            // OXE-351: the cell's text, made once and used for its title and its content.
            const plain = value === null || value === undefined ? null : plainCell(value)
            const active = focus?.row === position && focus.column === columnPosition
            const classes = [pinLeft.has(column) ? 'is-pinned' : '', value === null || value === undefined ? 'is-null' : typeof value === 'number' ? 'is-number' : '', inRange(position, columnPosition) ? 'is-range' : '', active ? 'is-focus' : ''].filter(Boolean).join(' ')
            return <span key={`${columns[column]}:${column}`} id={`${gridId}-cell-${position}-${columnPosition}`} role="gridcell" aria-selected={inRange(position, columnPosition)}
              className={classes || undefined} style={stickyStyle(column, widthOf(column))} title={plain === null ? t('grid.nullTitle') : plain.slice(0, 500)}
              onMouseDown={event => startDrag({ row: position, column: columnPosition }, event)}
              onMouseEnter={() => { if (dragging.current) setFocus({ row: position, column: columnPosition }) }}
              onContextMenu={event => {
                event.preventDefault()
                setFocus({ row: position, column: columnPosition })
                setAnchor({ row: position, column: columnPosition })
                setHeaderMenu(null)
                setCellPoint({ x: event.clientX, y: event.clientY })
                setCellMenu({ position, columnPosition, rowIndex: index, columnIndex: column })
              }}
              onDoubleClick={() => onOpenCell ? onOpenCell({ column: columns[column], ...(types?.[column] ? { type: types[column] } : {}), value, row: index }) : onCopy?.(plain ?? plainCell(value))}>{plain === null ? SQL_NULL : value === SQL_NULL ? `"${SQL_NULL}"` : plain}</span>
          })}
          {cellMenu?.position === position && <AnchoredMenu open point={cellPoint} onOpenChange={open => { if (!open) setCellMenu(null) }}
            label={t('contextMenu.cellLabel', { column: columns[cellMenu.columnIndex] ?? '' })}
            items={cellItems(cellMenu.rowIndex, cellMenu.columnIndex)}
            returnFocus={() => scroller.current} />}
        </div>
      })}
    </div>
  </div>
  </div>
}
