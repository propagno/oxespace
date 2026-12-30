import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { csvParseRows, tsvParseRows, dsvFormat } from 'd3-dsv'
import DOMPurify from 'dompurify'
import { ChevronLeft, ChevronRight, Columns3, Pin, WrapText } from 'lucide-react'
import { ErrorState, IconButton, LoadingState, SearchInput } from '../../ui'
import { MarkdownPreview } from '../Preview/MarkdownPreview'
import { BinaryPreview } from '../Preview/BinaryPreview'
import './ThreadDocument.css'

const PAGE_SIZE = 25
const MAX_CHARS = 512 * 1024

function parseRows(content: string, tsv: boolean): string[][] | null {
  // Bound work before parsing, including an adversarial row of empty cells.
  const text = content.replace(/^\uFEFF/, '')
  const first = text.split(/\r?\n/, 1)[0].replace(/"(?:[^"]|"")*"/g, '')
  const delimiter = tsv ? '\t' : first.split(';').length > first.split(',').length ? ';' : ','
  let cells = 0
  for (const char of text) if ((char === delimiter || char === '\n' || char === '\r') && ++cells > 50000) return null
  const parse = tsv ? tsvParseRows : delimiter === ';' ? dsvFormat(';').parseRows : csvParseRows
  const rows = parse(text)
  return rows.some(row => row.length > 80) ? null : rows
}

const MIN_COLUMN = 88
const MAX_COLUMN = 720

// Bound the sample independently of pagination and filtering so the layout does not jump.
function columnWidths(rows: string[][]): number[] {
  const count = rows.reduce((max, row) => Math.max(max, row.length), 0)
  const widths = Array.from({ length: count }, (_, i) => Math.max(MIN_COLUMN, Math.min(320, 40 + (rows[0]?.[i]?.length ?? 0) * 8)))
  for (const row of rows.slice(1, 101)) {
    row.forEach((value, i) => { widths[i] = Math.max(widths[i], Math.min(296, 32 + value.length * 7)) })
  }
  return widths
}

function ColumnGrip({ label, width, onResize, onFit }: {
  label: string; width: number; onResize: (px: number) => void; onFit: () => void
}): ReactElement {
  const drag = useRef<{ x: number; width: number } | null>(null)
  return <span className="thread-sheet-grip" role="separator" tabIndex={0} aria-orientation="vertical"
    aria-label={label} aria-valuenow={width} aria-valuemin={MIN_COLUMN} aria-valuemax={MAX_COLUMN}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return
      event.preventDefault()
      event.currentTarget.focus({ preventScroll: true })
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { x: event.clientX, width }
    }}
    onPointerMove={event => {
      if (drag.current && event.currentTarget.hasPointerCapture(event.pointerId)) {
        onResize(drag.current.width + event.clientX - drag.current.x)
      }
    }}
    onLostPointerCapture={() => { drag.current = null }}
    onDoubleClick={onFit}
    onKeyDown={event => {
      if (event.altKey || event.ctrlKey || event.metaKey) return
      const step = event.shiftKey ? 32 : 8
      if (event.key === 'ArrowLeft') onResize(width - step)
      else if (event.key === 'ArrowRight') onResize(width + step)
      else if (event.key === 'Home') onResize(MIN_COLUMN)
      else if (event.key === 'End') onResize(MAX_COLUMN)
      else if (event.key === 'Enter') onFit()
      else return
      event.preventDefault()
      event.stopPropagation()
    }} />
}

function Spreadsheet({ rows }: { rows: string[][] }): ReactElement {
  const { t } = useTranslation('thread')
  const [query, setQuery] = useState('')
  const [wrap, setWrap] = useState(true)
  const [pin, setPin] = useState(false)
  const [start, setStart] = useState(0)
  const [overrides, setOverrides] = useState<Record<number, number>>({})
  const grid = useRef<HTMLDivElement>(null)
  const natural = useMemo(() => columnWidths(rows), [rows])
  const [available, setAvailable] = useState(0)
  useEffect(() => {
    const el = grid.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setAvailable(el.clientWidth))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Only absorb a small deficit. On narrower screens preserve readable measures and scroll the grid.
  const preferred = natural.reduce((sum, width) => sum + width, 0)
  const flexible = preferred - natural.length * MIN_COLUMN
  const ratio = flexible > 0 ? (available - natural.length * MIN_COLUMN) / flexible : 0
  const defaults = natural.map(width => ratio >= 0.8 && ratio < 1
    ? MIN_COLUMN + Math.floor((width - MIN_COLUMN) * ratio) : width)
  const widths = defaults.map((width, i) => overrides[i] ?? width)
  // Suspend pinning when one column would obscure most of the scrollable grid.
  const canPin = widths.length > 1 && (!available || widths[0] <= available / 2)
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return rows.slice(1).filter(row => !needle || row.some(cell => cell.toLowerCase().includes(needle)))
  }, [rows, query])
  const total = matches.length
  const label = t('pathLink.searchRows')
  const page = (offset: number): void => {
    setStart(offset)
    if (grid.current) grid.current.scrollTop = 0
  }
  const resize = (i: number, width: number): void => {
    const next = Math.max(MIN_COLUMN, Math.min(MAX_COLUMN, Math.round(width)))
    setOverrides(old => old[i] === next ? old : { ...old, [i]: next })
  }
  return <div className="thread-sheet">
    <div className="thread-sheet-tools">
      <SearchInput size="sm" value={query} aria-label={label} placeholder={label} clearLabel={t('pathLink.clearSearch')}
        onKeyDown={event => {
          // The dialog consumes the first Escape in capture phase to preserve the sheet.
          if (event.defaultPrevented && event.key === 'Escape' && query) { setQuery(''); page(0) }
        }}
        onChange={value => { setQuery(value); page(0) }} />
      <IconButton size="sm" label={t('pathLink.fitColumns')} icon={<Columns3 size={15} />}
        onClick={() => { setOverrides({}); if (grid.current) grid.current.scrollLeft = 0 }} />
      <IconButton size="sm" label={t('pathLink.wrapCells')} icon={<WrapText size={15} />} aria-pressed={wrap} onClick={() => setWrap(value => !value)} />
      {widths.length > 1 && <IconButton size="sm" label={t('pathLink.pinColumn')} icon={<Pin size={15} />} aria-pressed={pin && canPin}
        disabled={!canPin} onClick={() => setPin(value => !value)} />}
      <span role="status">{total ? t('pathLink.rows', { start: start + 1, end: Math.min(total, start + PAGE_SIZE), total }) : t('pathLink.noRows')}</span>
      <IconButton size="sm" label={t('pathLink.previousPage')} icon={<ChevronLeft size={14} />} disabled={!start} onClick={() => page(start - PAGE_SIZE)} />
      <IconButton size="sm" label={t('pathLink.nextPage')} icon={<ChevronRight size={14} />} disabled={start + PAGE_SIZE >= total} onClick={() => page(start + PAGE_SIZE)} />
    </div>
    <div ref={grid} className="thread-sheet-grid scrollbar-sleek" tabIndex={0}
      style={{ scrollPaddingInlineStart: pin && canPin ? widths[0] : undefined }}>
      <table data-wrap={wrap} data-pin={pin && canPin} style={{ width: widths.reduce((total, width) => total + width, 0) }}>
        <colgroup>{widths.map((width, col) => <col key={col} style={{ width }} />)}</colgroup>
        <thead><tr>{widths.map((width, col) => {
          const name = rows[0]?.[col] || t('pathLink.column', { number: col + 1 })
          return <th key={col} scope="col">
            <span title={name}>{name}</span>
            <ColumnGrip label={t('pathLink.resizeColumn', { name })} width={width}
              onResize={px => resize(col, px)} onFit={() => resize(col, defaults[col])} />
          </th>
        })}</tr></thead>
        <tbody>{matches.slice(start, start + PAGE_SIZE).map((row, index) =>
          <tr key={index}>{widths.map((_, col) => <td key={col} title={wrap ? undefined : row[col]}>{row[col]}</td>)}</tr>)}</tbody>
      </table>
    </div>
  </div>
}

function StaticHtml({ content }: { content: string }): ReactElement {
  const { t } = useTranslation('thread')
  // Inert local document only. No file:// navigation, preload, forms or remote requests.
  const html = useMemo(() => DOMPurify.sanitize(content, {
    ALLOWED_TAGS: 'main section article header footer aside div span p h1 h2 h3 h4 h5 h6 small strong em b i code pre br hr table thead tbody th td tr ul li ol blockquote details summary'.split(' '),
    ALLOWED_ATTR: ['colspan', 'rowspan', 'lang', 'dir'],
    ALLOW_DATA_ATTR: false
  }), [content])
  const title = t('pathLink.staticHtml')
  return <div className="thread-sheet">
    <small>{title}</small>
    <iframe title={title} sandbox="" referrerPolicy="no-referrer"
      srcDoc={'<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><style>body{color-scheme:light dark;font:16px/1.5 system-ui;overflow-wrap:anywhere}table{border-collapse:collapse}th,td{border:1px solid;padding:6px}</style>' + html} />
  </div>
}

function DocumentContent({ content, path }: { content: string; path: string }): ReactElement {
  const { t } = useTranslation('thread')
  if (content.length <= MAX_CHARS) {
    if (!/\.(md|markdown|html?|csv|tsv)$/i.test(path)) {
      return <pre className="thread-outside-file-content" tabIndex={0}><code>{content}</code></pre>
    }
    if (/\.html?$/i.test(path)) return <StaticHtml content={content} />
    if (/\.(md|markdown)$/i.test(path)) return <MarkdownPreview content={content} />
    const rows = parseRows(content, /\.tsv$/i.test(path))
    if (rows) return <Spreadsheet rows={rows} />
  }
  return <><p>{t('pathLink.previewLimit')}</p><pre className="thread-outside-file-content">{content}</pre></>
}

type DocumentLocation = { workspaceId: string; rootPath: string; relativePath: string }

export function ThreadDocument(location: DocumentLocation): ReactElement {
  return <DocumentPreview key={JSON.stringify([location.workspaceId, location.rootPath, location.relativePath])} {...location} />
}

function DocumentPreview({ workspaceId, rootPath, relativePath }: DocumentLocation): ReactElement {
  const { t } = useTranslation('thread')
  const pdf = /\.pdf$/i.test(relativePath)
  const [text, setText] = useState<string | null>()
  useEffect(() => {
    if (pdf) return
    let current = true
    void window.oxe.fs.readFile({ workspaceId, rootPath, relativePath }).then(
      file => { if (current) setText(file.content) },
      () => { if (current) setText(null) }
    )
    return () => { current = false }
  }, [pdf, workspaceId, rootPath, relativePath])
  if (pdf) return <BinaryPreview workspaceId={workspaceId} rootPath={rootPath} relativePath={relativePath} kind="pdf" />
  if (text === null) return <ErrorState compact title={t('outsideFile.failed', { path: relativePath })} />
  if (text === undefined) return <LoadingState label={t('outsideFile.loading', { path: relativePath })} />
  return <DocumentContent content={text} path={relativePath} />
}
