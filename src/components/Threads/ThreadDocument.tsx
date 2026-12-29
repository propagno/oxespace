import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { csvParseRows, tsvParseRows, dsvFormat } from 'd3-dsv'
import DOMPurify from 'dompurify'
import { ChevronLeft, ChevronRight } from 'lucide-react'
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

function Spreadsheet({ rows }: { rows: string[][] }): ReactElement {
  const { t } = useTranslation('thread')
  const [query, setQuery] = useState('')
  const [start, setStart] = useState(0)
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return rows.slice(1).filter(row => !needle || row.some(cell => cell.toLowerCase().includes(needle)))
  }, [rows, query])
  const total = matches.length
  const label = t('pathLink.searchRows')
  return <div className="thread-sheet">
    <div className="thread-sheet-tools">
      <SearchInput size="sm" value={query} aria-label={label} placeholder={label} clearLabel={t('pathLink.clearSearch')}
        onChange={value => { setQuery(value); setStart(0) }} />
      <span role="status">{total ? t('pathLink.rows', { start: start + 1, end: Math.min(total, start + PAGE_SIZE), total }) : t('pathLink.noRows')}</span>
      <IconButton size="sm" label={t('pathLink.previousPage')} icon={<ChevronLeft size={14} />} disabled={!start} onClick={() => setStart(start - PAGE_SIZE)} />
      <IconButton size="sm" label={t('pathLink.nextPage')} icon={<ChevronRight size={14} />} disabled={start + PAGE_SIZE >= total} onClick={() => setStart(start + PAGE_SIZE)} />
    </div>
    <div className="thread-sheet-grid scrollbar-sleek" tabIndex={0}>
      <table>
        <thead><tr>{rows[0]?.map((name, col) => <th key={col} scope="col">{name}</th>)}</tr></thead>
        <tbody>{matches.slice(start, start + PAGE_SIZE).map((row, index) =>
          <tr key={index}>{row.map((cell, col) => <td key={col}>{cell}</td>)}</tr>)}</tbody>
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

export function ThreadDocument({ workspaceId, rootPath, relativePath }: DocumentLocation): ReactElement {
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
