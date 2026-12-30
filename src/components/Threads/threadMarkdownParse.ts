import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import { highlightCode, languageId, languageName, type CodeToken, type TokenKind } from './codeHighlight'
import { mathOf, protectMath } from './mathSource'

export interface ThreadNodeData {
  threadTokens?: CodeToken[]
  threadLanguageName?: string | null
  threadFilename?: string | null
  threadMathHtml?: string | null
}

const SAFE_FENCE_FILENAME_RE = /^(?:[\w.@+-]+\/)*[\w.@+-]+\.[A-Za-z0-9]{1,12}$/
const META_FILENAME_RE = /(?:^|\s)(?:title|file|filename|path)=["']?([^\s"']+)["']?/i
const COLON_FILENAME_RE = /(?:^|\s)language-[^\s:]+:([^\s]+)/
export const MEDIA_MENTION_RE = /(?:[\w./\\-]+\/)?[\w.-]+\.(?:png|jpe?g|webp|gif|avif|mp4|webm|mov)\b/gi

function splitMediaMentions(text: string): ThreadHastChild[] {
  if (!text || !text.includes('.')) return [{ type: 'text', value: text }]
  MEDIA_MENTION_RE.lastIndex = 0
  let match: RegExpExecArray | null
  let cursor = 0
  const out: ThreadHastChild[] = []
  while ((match = MEDIA_MENTION_RE.exec(text)) !== null) {
    const raw = match[0]
    const start = match.index
    // Skip URLs (e.g. https://example.com/a.png) and degenerate dot-only prefixes.
    const prefix = text.slice(Math.max(0, start - 3), start)
    if (prefix.endsWith('://') || /^\.{1,2}\./.test(raw)) continue
    if (start > cursor) out.push({ type: 'text', value: text.slice(cursor, start) })
    out.push({
      type: 'element',
      tagName: 'span',
      properties: { 'data-media-mention': raw },
      children: [{ type: 'text', value: raw }]
    })
    cursor = start + raw.length
  }
  if (out.length === 0) return [{ type: 'text', value: text }]
  if (cursor < text.length) out.push({ type: 'text', value: text.slice(cursor) })
  return out
}

function sanitizeFenceFilename(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const normalized = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '')
  if (!normalized || normalized.length > 260) return null
  if (/[\u0000-\u001f\u007f]/.test(normalized)) return null
  const parts = normalized.split('/')
  if (parts.some(part => !part || part === '.' || part === '..')) return null
  return normalized
}

/** Extracts an optional filename annotation from fence metadata (`title="foo.ts"`, `file=...`) or `lang:path`. */
export function extractFenceFilename(meta: unknown, className?: string): string | null {
  if (typeof meta === 'string' && meta.trim()) {
    const named = META_FILENAME_RE.exec(meta)
    if (named?.[1]) return sanitizeFenceFilename(named[1])
    const trimmed = meta.trim()
    if (!/\s/.test(trimmed) && SAFE_FENCE_FILENAME_RE.test(trimmed)) return sanitizeFenceFilename(trimmed)
  }
  const colon = COLON_FILENAME_RE.exec(className ?? '')
  if (colon?.[1]) return sanitizeFenceFilename(colon[1])
  return null
}

export interface ThreadHastText {
  type: 'text'
  value: string
}

export interface ThreadHastElement {
  type: 'element'
  tagName: string
  properties: Record<string, unknown>
  children: ThreadHastChild[]
  data?: ThreadNodeData
}

export type ThreadHastChild = ThreadHastElement | ThreadHastText

export interface ThreadHastRoot {
  type: 'root'
  children: ThreadHastChild[]
}

const VALID_TOKEN_KINDS = new Set<TokenKind>([
  'comment', 'string', 'keyword', 'number', 'literal', 'function',
  'type', 'tag', 'attr', 'added', 'removed', 'meta'
])

/** HTML tags Markdown + GFM can legitimately emit; excludes executable/embedded tags like script, iframe, object, embed, style. */
const SAFE_TAGS = new Set<string>([
  'a', 'abbr', 'b', 'blockquote', 'br', 'caption', 'cite', 'code', 'col', 'colgroup',
  'dd', 'del', 'details', 'div', 'dl', 'dt', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'hr', 'i', 'img', 'input', 'ins', 'kbd', 'li', 'mark', 'ol', 'p', 'pre', 'q', 's',
  'samp', 'section', 'small', 'span', 'strong', 'sub', 'summary', 'sup',
  'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'time', 'tr', 'u', 'ul', 'var'
])

const URL_PROPERTIES = new Set<string>([
  'action', 'background', 'cite', 'data', 'formaction', 'href', 'longdesc', 'ping', 'poster', 'src', 'usemap'
])

const UNSAFE_PROTOCOL = /^\s*(?:javascript|vbscript):/i
const DISALLOWED_PROPERTIES = new Set<string>(['dangerouslysetinnerhtml', 'srcdoc', 'formaction', 'xlink:href', 'xlinkhref'])

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkRehype)

function classNameOf(properties: Record<string, unknown> | undefined): string | undefined {
  const raw = properties?.className
  if (typeof raw === 'string') return raw
  if (Array.isArray(raw)) return raw.filter((item): item is string => typeof item === 'string').join(' ')
  return undefined
}

/** Rich fences accept the same language case and :filename suffix as highlighted snippets. */
export function richFenceLanguage(className?: string): 'math' | 'mermaid' | null {
  const id = languageId(className)
  return id === 'math' || id === 'mermaid' ? id : null
}

function plainTextOf(children: unknown[]): string | null {
  let out = ''
  for (const child of children) {
    if (!child || typeof child !== 'object') return null
    const node = child as { type?: unknown; value?: unknown }
    if (node.type !== 'text' || typeof node.value !== 'string') return null
    out += node.value
  }
  return out
}

function stripAndEnrich(
  node: unknown,
  inPre: boolean,
  inLink: boolean,
  inCode: boolean,
  renderMath?: (tex: string, display: boolean) => string | null
): ThreadHastChild[] {
  if (!node || typeof node !== 'object') return []
  const record = node as { type?: unknown; value?: unknown; tagName?: unknown; properties?: Record<string, unknown>; children?: unknown[]; data?: { meta?: unknown } }
  if (record.type === 'text') {
    if (typeof record.value !== 'string') return []
    if (!inPre && !inLink && !inCode) return splitMediaMentions(record.value)
    return [{ type: 'text', value: record.value }]
  }
  if (record.type !== 'element' || typeof record.tagName !== 'string') return []

  const tagName = record.tagName
  const nextInPre = inPre || tagName === 'pre'
  const nextInLink = inLink || tagName === 'a'
  const nextInCode = inCode || tagName === 'code'
  const rawChildren = Array.isArray(record.children) ? record.children : []
  const children: ThreadHastChild[] = []
  for (const child of rawChildren) {
    const clean = stripAndEnrich(child, nextInPre, nextInLink, nextInCode, renderMath)
    if (clean.length) children.push(...clean)
  }

  const properties = record.properties ? { ...record.properties } : {}
  let data: ThreadNodeData | undefined

  if (tagName === 'code') {
    const className = classNameOf(properties)
    const text = plainTextOf(children)
    if (inPre && text !== null) {
      const special = richFenceLanguage(className)
      if (special === 'math') {
        const tex = text.replace(/\n$/, '')
        if (tex && renderMath) data = { threadMathHtml: renderMath(tex, true) }
      } else if (special !== 'mermaid') {
        const filename = extractFenceFilename(record.data?.meta, className)
        if (className) {
          const id = languageId(className)
          data = {
            threadLanguageName: languageName(id),
            threadTokens: highlightCode(text, id),
            ...(filename ? { threadFilename: filename } : {})
          }
        } else if (filename) {
          data = { threadFilename: filename }
        }
      }
    } else if (!inPre && !inLink && !className && text !== null) {
      const tex = mathOf(text)
      if (tex !== null && renderMath) data = { threadMathHtml: renderMath(tex, false) }
    }
  }

  return [
    data
      ? { type: 'element', tagName, properties, children, data }
      : { type: 'element', tagName, properties, children }
  ]
}

/**
 * Parses Markdown (GFM) into a serializable hast root without allowDangerousHtml.
 * Attaches code highlight tokens/language names to fenced code blocks, and KaTeX HTML when `renderMath` is provided.
 */
export function parseMarkdownHast(
  text: string,
  renderMath?: (tex: string, display: boolean) => string | null
): ThreadHastRoot {
  const source = protectMath(text)
  return toThreadTree(processor.parse(source), renderMath)
}

/** In a single unindented open fence every character after the info line
 * is literal. Skip remark's document scan on each append, but keep the
 * standard code conversion, highlighting and sanitization. A possible
 * closer, metadata, normalization or richer preview needs the full parser. */
export function parseOpenCodeFence(text: string): ThreadHastRoot | undefined {
  const opener = /^(```|~~~)([a-zA-Z0-9_+#-]*)\n/.exec(text)
  if (!opener || richFenceLanguage(`language-${opener[2]}`)) return
  const body = text.slice(opener[0].length)
  if (body.includes(opener[1]) || body.includes('\r') || body.includes('\0')) return
  // mdast excludes the last line ending. remark-rehype restores it for nonempty code.
  const value = body.endsWith('\n') ? body.slice(0, -1) : body
  return toThreadTree({ type: 'root', children: [{ type: 'code', lang: opener[2] || null, value }] })
}

/**
 * Optimization for rectangular, literal GFM rows. Let remark
 * validate the header and alignment. Only skip tokenizing cells whose
 * alphabet excludes markup, escapes, entities, controls and autolinks.
 * The normal conversion still handles media mentions and sanitization.
 */
export function parseLiteralTable(header: string, rows: readonly string[]): ThreadHastRoot | undefined {
  const literal = /^[\p{L}\p{M}\p{N} .,/%+()|-]+$/u
  if (!rows.length || rows.some(row =>
    !row.startsWith('|') || !row.endsWith('|') || !literal.test(row) || /www\./i.test(row)
  )) return
  const root = processor.parse(header)
  const table = root.children[0]
  if (root.children.length !== 1 || table?.type !== 'table' || table.children.length !== 1) return
  const columns = table.children[0].children.length
  for (const row of rows) {
    const cells = row.slice(1, -1).split('|')
    if (cells.length !== columns) return
    table.children.push({
      type: 'tableRow',
      children: cells.map(cell => {
        const value = cell.trim()
        return { type: 'tableCell', children: value ? [{ type: 'text', value }] : [] }
      })
    })
  }
  return toThreadTree(root)
}

/** Small streaming tables can stay inline. The caller routes dense tables
 * to the worker before attempting this bounded shortcut. */
export function parseShortTable(text: string): ThreadHastRoot | undefined {
  if (text.length < 512 || text.length >= 8192 || !text.startsWith('|') || /[\r$\\[\]]/.test(text)) return
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  if (lines.length < 3 || lines.length > 120 || !lines[1].startsWith('|') || !lines[1].includes('-')) return
  return parseLiteralTable(lines[0] + '\n' + lines[1] + '\n', lines.slice(2))
}

function toThreadTree(
  root: ReturnType<typeof processor.parse>,
  renderMath?: (tex: string, display: boolean) => string | null
): ThreadHastRoot {
  const raw = processor.runSync(root) as { children?: unknown[] }
  const children: ThreadHastChild[] = []
  for (const child of raw.children ?? []) {
    const clean = stripAndEnrich(child, false, false, false, renderMath)
    if (clean.length) children.push(...clean)
  }
  return { type: 'root', children }
}

function sanitizeData(raw: unknown): ThreadNodeData | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const source = raw as Record<string, unknown>
  const out: ThreadNodeData = {}
  let hasAny = false

  if (Array.isArray(source.threadTokens)) {
    const tokens: CodeToken[] = []
    let valid = true
    for (const item of source.threadTokens) {
      if (!item || typeof item !== 'object') { valid = false; break }
      const token = item as { text?: unknown; kind?: unknown }
      if (typeof token.text !== 'string') { valid = false; break }
      if (token.kind !== null && (typeof token.kind !== 'string' || !VALID_TOKEN_KINDS.has(token.kind as TokenKind))) {
        valid = false
        break
      }
      tokens.push({ text: token.text, kind: token.kind as TokenKind | null })
    }
    if (valid) { out.threadTokens = tokens; hasAny = true }
  }

  if (typeof source.threadLanguageName === 'string' || source.threadLanguageName === null) {
    out.threadLanguageName = source.threadLanguageName
    hasAny = true
  }

  if (source.threadFilename === null) {
    out.threadFilename = null
    hasAny = true
  } else if (typeof source.threadFilename === 'string') {
    const safeFilename = sanitizeFenceFilename(source.threadFilename)
    if (safeFilename) {
      out.threadFilename = safeFilename
      hasAny = true
    }
  }

  if (typeof source.threadMathHtml === 'string' || source.threadMathHtml === null) {
    out.threadMathHtml = source.threadMathHtml
    hasAny = true
  }

  return hasAny ? out : undefined
}

function sanitizeNode(node: unknown, urlTransform: (url: string, key: string) => string): ThreadHastChild | null {
  if (!node || typeof node !== 'object') return null
  const record = node as { type?: unknown; value?: unknown; tagName?: unknown; properties?: unknown; children?: unknown; data?: unknown }

  if (record.type === 'text') {
    return typeof record.value === 'string' ? { type: 'text', value: record.value } : null
  }
  if (record.type !== 'element' || typeof record.tagName !== 'string') return null

  const tagName = record.tagName.toLowerCase()
  if (!SAFE_TAGS.has(tagName)) return null

  const properties: Record<string, unknown> = {}
  if (record.properties && typeof record.properties === 'object' && !Array.isArray(record.properties)) {
    for (const [key, value] of Object.entries(record.properties as Record<string, unknown>)) {
      const lower = key.toLowerCase()
      if (lower.startsWith('on') || DISALLOWED_PROPERTIES.has(lower)) continue
      if (URL_PROPERTIES.has(lower)) {
        const transformed = urlTransform(String(value ?? ''), lower)
        properties[key] = UNSAFE_PROTOCOL.test(transformed) ? '' : transformed
        continue
      }
      if (typeof value === 'string') {
        if (UNSAFE_PROTOCOL.test(value)) continue
        properties[key] = value
      } else if (typeof value === 'number' || typeof value === 'boolean') {
        properties[key] = value
      } else if (Array.isArray(value)) {
        properties[key] = value.filter((item): item is string | number =>
          (typeof item === 'string' && !UNSAFE_PROTOCOL.test(item)) || typeof item === 'number'
        )
      }
    }
  }

  const children: ThreadHastChild[] = []
  if (Array.isArray(record.children)) {
    for (const child of record.children) {
      const clean = sanitizeNode(child, urlTransform)
      if (clean) children.push(clean)
    }
  }

  const data = sanitizeData(record.data)
  return data
    ? { type: 'element', tagName, properties, children, data }
    : { type: 'element', tagName, properties, children }
}

/**
 * Sanitizes any hast tree (including forged payloads from a worker) before React renders it:
 * drops raw/executable nodes, strips on* handlers, and transforms URL properties.
 */
export function sanitizeThreadHast(
  tree: unknown,
  urlTransform: (url: string, key: string) => string
): ThreadHastRoot {
  if (!tree || typeof tree !== 'object') return { type: 'root', children: [] }
  const root = tree as { type?: unknown; children?: unknown }
  if (root.type !== 'root' || !Array.isArray(root.children)) return { type: 'root', children: [] }
  const children: ThreadHastChild[] = []
  for (const child of root.children) {
    const clean = sanitizeNode(child, urlTransform)
    if (clean) children.push(clean)
  }
  return { type: 'root', children }
}
