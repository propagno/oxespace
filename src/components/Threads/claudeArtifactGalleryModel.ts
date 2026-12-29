import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import type { ThreadApi, ThreadHistoryPage, ThreadSnapshot } from '../../../shared/types/thread'
import { EARLIER_EVENT_LIMIT } from '../../store/thread.store'
import { claudeArtifactLink } from './claudeArtifactLink'
import { extractFenceFilename } from './threadMarkdownParse'

type Link = NonNullable<ReturnType<typeof claudeArtifactLink>> & { kind: 'link'; label?: string }
type Local = { kind: 'html' | 'mermaid'; name: string | null; code: string }
export type ArtifactVersion = Link | Local
export type GalleryItem = { name: string; versions: ArtifactVersion[] }

// Parse only candidate replies, without syntax highlighting, rendering or fetching their contents.
const markdown = unified().use(remarkParse).use(remarkGfm)
type MarkdownNode = ReturnType<typeof markdown.parse>['children'][number]

function plainText(node: MarkdownNode): string {
  if ('children' in node) return node.children.map(plainText).join('')
  return node.type === 'text' || node.type === 'inlineCode' ? node.value : ''
}

function extractArtifacts(text: string): ArtifactVersion[] {
  if (!/claude\.ai(?::443)?\/|(?:`{3}|~{3})[ \t]*(?:html?|mermaid)\b/i.test(text)) return []
  const nodes = markdown.parse(text).children
  const references = new Map<string, string>()
  const found: ArtifactVersion[] = []
  function visit(node: MarkdownNode) {
    if (node.type === 'code') {
      const language = node.lang?.split(':')[0].toLowerCase()
      const kind = language === 'htm' ? 'html' : language
      if ((kind === 'html' || kind === 'mermaid') && node.value.trim()) {
        const name = extractFenceFilename(node.meta, `language-${node.lang}`)
        found.push({ kind, code: node.value, name })
      }
    } else if (node.type === 'link' || node.type === 'linkReference' || node.type === 'inlineCode') {
      const href = node.type === 'inlineCode' ? node.value.trim()
        : node.type === 'link' ? node.url : references.get(node.identifier)
      const link = href && claudeArtifactLink(href)
      if (link) {
        const label = plainText(node).trim()
        found.push({ kind: 'link', ...link, label: label !== href ? label : undefined })
      }
    } else if ('children' in node) node.children.forEach(visit)
  }
  for (const node of nodes) {
    if (node.type === 'definition' && !references.has(node.identifier)) references.set(node.identifier, node.url)
  }
  nodes.forEach(visit)
  return found
}

function groupArtifacts(pages: ArtifactVersion[][]): GalleryItem[] {
  const items = new Map<string, GalleryItem>()
  const links = new Set<string>()
  const sources = new Map<string, Set<string>>()
  for (const page of pages.reverse()) {
    for (const version of page) {
      let key: string
      let name: string
      if (version.kind === 'link') {
        if (links.has(version.url)) continue
        links.add(version.url)
        key = `link:${version.id}`
        name = version.id
      } else {
        // Without a filename only exact copies are known to be the same local artifact.
        key = version.name ? `${version.kind}:file:${version.name}` : `${version.kind}:code:${version.code}`
        name = version.name ?? (version.kind === 'html' ? 'HTML' : 'Mermaid')
        const seen = sources.get(key) ?? new Set<string>()
        if (seen.has(version.code)) continue
        seen.add(version.code)
        sources.set(key, seen)
      }
      const item: GalleryItem = items.get(key) ?? { name, versions: [] }
      item.versions.push(version)
      items.set(key, item)
    }
  }
  return [...items.values()]
}

/** Keep the timeline and its retention window intact. Only extracted items survive each IPC page. */
export async function readGallery(snapshot: ThreadSnapshot, history: ThreadApi['history'], signal: AbortSignal) {
  const pages: ArtifactVersion[][] = []
  let partial = false
  let page = snapshot.page
  let events = snapshot.events
  let start = performance.now()
  try {
    while (!signal.aborted) {
      const hits: ArtifactVersion[] = []
      pages.push(hits)
      for (const event of events) {
        if (event.type !== 'message' || event.role !== 'assistant') continue
        try {
          for (const item of extractArtifacts(event.text)) hits.push(item)
        } catch { partial = true }
        if (performance.now() - start > 12) {
          await new Promise<void>(resolve => setTimeout(resolve, 0))
          if (signal.aborted) return
          start = performance.now()
        }
      }
      if (!page?.hasMore) break
      const before = page.before
      if (!history || before === undefined || !Number.isSafeInteger(before)) {
        partial = true
        break
      }
      // Native history can have zero and negative cursors.
      const older: ThreadHistoryPage = await history(snapshot.thread.id, before, EARLIER_EVENT_LIMIT, snapshot.turnWindow)
      if (signal.aborted) return
      if ((older.epoch !== undefined && older.epoch !== snapshot.sync?.epoch) ||
        (older.hasMore && (older.before === undefined || older.before >= before))) {
        partial = true
        break
      }
      page = older
      events = older.events
    }
  } catch { partial = true }
  if (!signal.aborted) return { items: groupArtifacts(pages), partial }
}
