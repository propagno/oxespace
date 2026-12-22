import {
  Children,
  cloneElement,
  isValidElement,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode
} from 'react'
import { createPortal } from 'react-dom'
import { Check, Copy, Maximize2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button, IconButton } from '../../ui'
import styles from './ThreadMarkdownTable.module.css'

export type CellAlign = 'left' | 'right' | 'center'
export type ColKind = 'numeric' | 'compact' | 'medium' | 'prose'

export type TableNode = {
  type?: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: TableNode[]
}

export interface TableColumnMeta {
  align?: CellAlign
  numeric: boolean
  colKind: ColKind
}

export interface TableAnalysis {
  cells: WeakMap<object, TableColumnMeta>
  colCount: number
  rowCount: number
  tsv: string
}

const PLACEHOLDER_CELL = /^(?:[-–—]|n\/a)?$/i
const NUMERIC_CELL = /^[$€£¥R~≈±+-]*\s*\d[\d.,\s]*%?(\s*(?:ms|s|m|h|d|k|M|G|T|B|KB|MB|GB|TB|KiB|MiB|GiB|px|em|rem|%|x|×))?$/i
const TOKEN_MAX = 48
const TABLE_PAGE = 100

function nodeText(node: TableNode): string {
  if (node.type === 'text') return node.value ?? ''
  return (node.children ?? []).map(nodeText).join('')
}

function cellPlain(children: ReactNode): string {
  if (typeof children === 'string' || typeof children === 'number') return String(children).replace(/\s+/g, ' ').trim()
  if (Array.isArray(children)) return children.map(cellPlain).join(' ').replace(/\s+/g, ' ').trim()
  if (children && typeof children === 'object' && 'props' in children) {
    return cellPlain((children as { props?: { children?: ReactNode } }).props?.children)
  }
  return ''
}

export function analyzeTable(table: TableNode | undefined): TableAnalysis {
  const cellsMap = new WeakMap<object, TableColumnMeta>()
  if (!table) return { cells: cellsMap, colCount: 0, rowCount: 0, tsv: '' }

  const rows: Array<{ head: boolean; cells: TableNode[] }> = []
  const walk = (node: TableNode, head: boolean) => {
    for (const child of node.children ?? []) {
      if (child.type !== 'element') continue
      if (child.tagName === 'tr') {
        rows.push({
          head,
          cells: (child.children ?? []).filter(
            cell => cell.type === 'element' && (cell.tagName === 'td' || cell.tagName === 'th')
          )
        })
      } else {
        walk(child, head || child.tagName === 'thead')
      }
    }
  }
  walk(table, false)

  const colCount = rows.reduce((max, row) => Math.max(max, row.cells.length), 0)
  const plain = (cell: TableNode) => nodeText(cell).replace(/\s+/g, ' ').trim()
  const bodyRows = rows.filter(row => !row.head)
  const rowCount = bodyRows.length

  for (let column = 0; column < colCount; column++) {
    const colEntries = rows.map(row => ({ head: row.head, cell: row.cells[column] })).filter(entry => entry.cell)
    const declared = colEntries
      .map(entry => entry.cell.properties?.align)
      .find((value): value is CellAlign => value === 'left' || value === 'right' || value === 'center')

    const texts = colEntries.map(({ cell }) => plain(cell))
    const bodyTexts = texts.filter((text, index) => !colEntries[index].head && !PLACEHOLDER_CELL.test(text))

    const numericColumn = bodyTexts.length > 0 && bodyTexts.every(text => NUMERIC_CELL.test(text))
    const align = declared ?? (numericColumn ? 'right' : undefined)

    const maxLen = bodyTexts.reduce((max, t) => Math.max(max, t.length), 0)
    const avgLen = bodyTexts.length ? bodyTexts.reduce((sum, t) => sum + t.length, 0) / bodyTexts.length : 0

    let colKind: ColKind = 'medium'
    if (numericColumn) {
      colKind = 'numeric'
    } else if (maxLen <= 24 && avgLen <= 18) {
      colKind = 'compact'
    } else if (maxLen > 75 || avgLen > 48) {
      colKind = 'prose'
    }

    for (const [index, { cell }] of colEntries.entries()) {
      const cellText = texts[index]
      const numeric = (numericColumn || align === 'right') && NUMERIC_CELL.test(cellText)
      cellsMap.set(cell, { ...(align ? { align } : {}), numeric, colKind })
    }
  }

  return {
    cells: cellsMap, colCount, rowCount,
    get tsv() { return rows.map(row => row.cells.map(plain).join('\t')).join('\n') }
  }
}

const TableColumnsContext = createContext<WeakMap<object, TableColumnMeta> | null>(null)

export function MarkdownTable({
  node,
  label,
  children
}: {
  node?: unknown
  label: string
  children?: ReactNode
}): ReactElement {
  const { t, i18n } = useTranslation('thread')
  const isPt = i18n.language === 'pt-BR'
  const analysis = useMemo(() => analyzeTable(node as TableNode | undefined), [node])

  const scrollRef = useRef<HTMLDivElement | null>(null)
  const [scrollState, setScrollState] = useState<{ left: boolean; right: boolean; overflows: boolean }>({
    left: false,
    right: false,
    overflows: false
  })
  const [copied, setCopied] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [limit, setLimit] = useState(TABLE_PAGE)
  // Only mount the requested rows. Column alignment and Copy refer to the complete table.
  const body = useMemo(() => {
    if (analysis.rowCount <= limit) return children
    let remaining = limit
    return Children.map(children, child => {
      if (!isValidElement<{ children?: ReactNode }>(child) || child.type !== 'tbody') return child
      const visible: ReactNode[] = []
      Children.forEach(child.props.children, row => {
        if (remaining <= 0) return
        if (isValidElement(row) && row.type === 'tr') remaining--
        visible.push(row)
      })
      return cloneElement(child, {}, visible)
    })
  }, [children, analysis.rowCount, limit])
  const more = analysis.rowCount > limit && <Button variant="ghost" size="sm" type="button"
    onClick={() => setLimit(value => value + TABLE_PAGE)}>
    {t('steps.showMoreLines', { count: Math.min(TABLE_PAGE, analysis.rowCount - limit) })}
  </Button>

  const syncScrollState = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const overflows = el.scrollWidth - el.clientWidth > 4
    const left = overflows && el.scrollLeft > 4
    const right = overflows && el.scrollLeft + el.clientWidth < el.scrollWidth - 4
    setScrollState(prev =>
      prev.left === left && prev.right === right && prev.overflows === overflows
        ? prev
        : { left, right, overflows }
    )
  }, [])

  useEffect(() => {
    syncScrollState()
    const el = scrollRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(syncScrollState)
    observer.observe(el)
    const tableEl = el.firstElementChild
    if (tableEl) observer.observe(tableEl)
    return () => observer.disconnect()
  }, [syncScrollState, analysis.colCount, analysis.rowCount])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1800)
    return () => window.clearTimeout(timer)
  }, [copied])

  useEffect(() => {
    if (!expanded) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setExpanded(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [expanded])

  const handleCopy = useCallback(() => {
    const text = analysis.tsv || scrollRef.current?.innerText || ''
    if (!text) return
    void navigator.clipboard?.writeText(text).then(() => setCopied(true)).catch(() => {})
  }, [analysis])

  const isWide = analysis.colCount >= 4 || scrollState.overflows
  const showToolbar = analysis.colCount >= 3 || analysis.rowCount >= 4 || scrollState.overflows
  const metaText =
    analysis.colCount > 0 && analysis.rowCount > 0
      ? isPt
        ? `${analysis.colCount} colunas · ${analysis.rowCount} ${analysis.rowCount === 1 ? 'linha' : 'linhas'}`
        : `${analysis.colCount} cols · ${analysis.rowCount} ${analysis.rowCount === 1 ? 'row' : 'rows'}`
      : label

  const copyLabel = copied ? (isPt ? 'Copiado' : 'Copied') : (isPt ? 'Copiar' : 'Copy')
  const expandLabel = isPt ? 'Expandir' : 'Expand'
  const closeLabel = t('markdownTable.close')
  const scrollHint = isPt ? 'Role horizontalmente' : 'Scroll horizontally'

  return (
    <TableColumnsContext.Provider value={analysis.cells}>
      <div
        className={styles.frame}
        data-ui="md-table-frame"
        data-wide={isWide ? 'true' : 'false'}
      >
        {showToolbar && (
          <div className={styles.toolbar}>
            <div className={styles.metaGroup}>
              <span className={styles.meta}>{metaText}</span>
              {scrollState.overflows && (
                <span className={styles.scrollHint} aria-hidden="true">
                  · {scrollHint}
                </span>
              )}
            </div>
            <div className={styles.actions}>
              <Button
                variant="ghost"
                size="sm"
                type="button"
                className={styles.actionBtn}
                onClick={handleCopy}
                title={copyLabel}
                aria-label={copyLabel}
              >
                {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                <span>{copyLabel}</span>
              </Button>
              {isWide && (
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  className={styles.actionBtn}
                  onClick={() => setExpanded(true)}
                  title={expandLabel}
                  aria-label={expandLabel}
                  data-testid="md-table-expand"
                >
                  <Maximize2 size={12} aria-hidden="true" />
                  <span>{expandLabel}</span>
                </Button>
              )}
            </div>
          </div>
        )}

        <div
          className={styles.scrollWrap}
          data-scroll-left={scrollState.left ? 'true' : 'false'}
          data-scroll-right={scrollState.right ? 'true' : 'false'}
        >
          <div
            ref={scrollRef}
            className="thread-table-scroll"
            data-ui="md-table"
            role="region"
            aria-label={label}
            tabIndex={0}
            onScroll={syncScrollState}
          >
            <table data-wide={isWide ? 'true' : 'false'}>{body}</table>
            {more}
          </div>
        </div>
      </div>

      {expanded &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className={styles.modalBackdrop}
            role="dialog"
            aria-modal="true"
            aria-label={label}
            data-testid="md-table-modal"
            onClick={event => {
              if (event.target === event.currentTarget) setExpanded(false)
            }}
          >
            <div className={styles.modalSheet}>
              <div className={styles.modalHeader}>
                <div className={styles.metaGroup}>
                  <strong className={styles.modalTitle}>{label}</strong>
                  <span className={styles.meta}>{metaText}</span>
                </div>
                <div className={styles.actions}>
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    className={styles.actionBtn}
                    onClick={handleCopy}
                    title={copyLabel}
                    aria-label={copyLabel}
                  >
                    {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                    <span>{copyLabel}</span>
                  </Button>
                  <IconButton
                    size="sm"
                    className={styles.closeBtn}
                    onClick={() => setExpanded(false)}
                    label={closeLabel}
                    title={closeLabel}
                    icon={<X size={15} aria-hidden="true" />}
                  />
                </div>
              </div>
              <div className={`thread-markdown ${styles.modalBody}`}>
                <table data-wide="true" data-modal="true">
                  {body}
                </table>
                {more}
              </div>
            </div>
          </div>,
          document.body
        )}
    </TableColumnsContext.Provider>
  )
}

export function MarkdownCell({
  as: Tag,
  node,
  children
}: {
  as: 'td' | 'th'
  node?: unknown
  children?: ReactNode
}): ReactElement {
  const columns = useContext(TableColumnsContext)
  const known = node && typeof node === 'object' ? columns?.get(node) : undefined
  const text = cellPlain(children)
  const numeric = known ? known.numeric : NUMERIC_CELL.test(text)
  const align = known ? known.align : numeric ? 'right' : undefined
  const colKind = known?.colKind
  const token = text.length > 0 && text.length <= TOKEN_MAX && !/\s/.test(text)

  return (
    <Tag
      {...(align ? { 'data-align': align } : {})}
      {...(numeric ? { 'data-numeric': 'true' as const } : {})}
      {...(colKind ? { 'data-col-kind': colKind } : {})}
      {...(token ? { 'data-token': 'true' as const } : {})}
    >
      {children}
    </Tag>
  )
}
