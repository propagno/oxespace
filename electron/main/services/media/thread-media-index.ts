import { perfJournal } from '../perf/perf-journal'
import { resolveBatchAsync } from './media-search'
import type { MediaResolveResult } from '../../../../shared/types/media'
import { setImmediate as yieldToMain } from 'node:timers/promises'
import { basename, isAbsolute } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { ThreadEvent, ThreadSnapshot } from '../../../../shared/types/thread'
import type { ThreadMediaGalleryItem } from '../../../../shared/types/media'
import { buildAttachmentMediaUrl, classifyMediaKind, isPathWithinRoots, resolveMediaTarget, type MediaResolveContext } from './media-protocol'

const MEDIA_EXT_RE = '(?:png|jpe?g|webp|gif|avif|svg|bmp|mp4|webm|mov|mkv|mp3|wav|ogg|m4a)'
export const MEDIA_HINT = new RegExp(`\\.(?:${MEDIA_EXT_RE}|ico|m4v|flac)`, 'i')
const FILE_URI_MEDIA_RE = new RegExp(`file:\\/\\/\\/[^\\s)"'<>\\]]+\\.${MEDIA_EXT_RE}`, 'gi')
// Scan each path-like token once. Trying the full path regexp at every
// character of a base64 payload blocks Electron's main loop for seconds.
const PATH_TOKEN_RE = /[\\/]?[\w.@+-]+(?:[\\/][\w.@+-]+)*/g
const MEDIA_END_RE = new RegExp('(?<=[\\w.@+-])\\.' + MEDIA_EXT_RE + '(?![\\w.-])', 'gi')
const MEDIA_JSON_KEYS = ['path', 'file_path', 'filePath', 'Path', 'target', 'outputPath', 'screenshotPath', 'imagePath']

function isMediaFilePath(value: string): boolean {
  const kind = classifyMediaKind(value)
  return kind === 'image' || kind === 'video' || kind === 'audio'
}

function collectRegexTargets(text: string): string[] {
  if (!MEDIA_HINT.test(text)) return []
  const found: string[] = []
  const seen = new Set<string>()
  const push = (raw: string) => {
    const clean = raw.trim().replace(/^["'`(<[]+|["'`>),.\]]+$/g, '')
    if (!clean || clean.length > 512) return
    if (/^https?:\/\//i.test(clean)) return
    if (!isMediaFilePath(clean)) return
    const key = clean.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      found.push(clean)
    }
  }
  for (const m of text.matchAll(FILE_URI_MEDIA_RE)) push(m[0])
  for (const part of text.matchAll(PATH_TOKEN_RE)) {
    const token = part[0]
    if (!token.includes('.')) continue
    // As with a greedy path match, prefer the last valid extension.
    let end = 0
    for (const match of token.matchAll(MEDIA_END_RE)) end = match.index + match[0].length
    if (!end || end > 512) continue
    // The drive letter may be the last character of a preceding token (file:///C:/).
    const at = part.index
    const drive = at >= 2 && text[at - 1] === ':' && /[A-Za-z]/.test(text[at - 2]) && /^[\\/]/.test(token)
    const start = drive ? at - 2 : token.startsWith('\\') ? at + 1 : at
    push(text.slice(start, at + end))
  }
  return found
}

function extractToolDetailPaths(detail: string): string[] {
  const trimmed = detail.trim()
  const out: string[] = []
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>
      for (const key of MEDIA_JSON_KEYS) {
        const val = parsed[key]
        if (typeof val === 'string' && isMediaFilePath(val) && !out.includes(val.trim())) out.push(val.trim())
      }
      if (out.length > 0) return out
    } catch { /* fall through to regex */ }
  }
  for (const candidate of collectRegexTargets(trimmed)) {
    if (!out.includes(candidate)) out.push(candidate)
  }
  return out
}

export interface ExtractedThreadMedia {
  /** Absolute or workspace-relative paths explicitly touched by tools in this conversation (feeds resolveContext.turnPaths). */
  turnPaths: string[]
  attachments: Array<{
    id: string
    name: string
    mimeType: string
    bytes: number
    eventId: string
    turnId?: string
    createdAt?: number
  }>
  toolTargets: Array<{
    target: string
    eventId: string
    turnId?: string
    agentId?: string
    attempt?: number
    toolName: string
    createdAt?: number
  }>
  markdownTargets: Array<{
    target: string
    eventId: string
    turnId?: string
    createdAt?: number
  }>
}

/**
 * Pure extractor: scans a thread's events in chronological order and collects all referenced
 * user attachments, tool-read/generated media paths, and markdown/plain-text media mentions.
 */
export function extractThreadMediaFromEvents(events: readonly ThreadEvent[]): ExtractedThreadMedia {
  const turnPaths: string[] = []
  const turnPathSet = new Set<string>()
  const attachments: ExtractedThreadMedia['attachments'] = []
  const toolTargets: ExtractedThreadMedia['toolTargets'] = []
  const markdownTargets: ExtractedThreadMedia['markdownTargets'] = []
  let activeTurnId: string | undefined

  const addTurnPath = (raw: string) => {
    const clean = raw.trim()
    if (!clean) return
    const key = clean.toLowerCase()
    if (!turnPathSet.has(key)) {
      turnPathSet.add(key)
      turnPaths.push(clean)
    }
  }

  for (const event of events) {
    if (event.type === 'message') {
      if (event.role === 'user') {
        activeTurnId = event.id
        if (event.attachments?.length) {
          for (const att of event.attachments) {
            attachments.push({
              id: att.id,
              name: att.name,
              mimeType: att.mimeType,
              bytes: att.bytes,
              eventId: event.id,
              turnId: activeTurnId
            })
          }
        }
      } else if (event.role === 'assistant' && event.text) {
        for (const target of collectRegexTargets(event.text)) {
          markdownTargets.push({ target, eventId: event.id, turnId: activeTurnId })
          if (isAbsolute(target) || /^[A-Za-z]:[\\/]/.test(target)) addTurnPath(target)
        }
      }
      continue
    }

    if (event.type === 'tool') {
      const turnId = event.turnId ?? activeTurnId
      const seenInTool = new Set<string>()
      const recordToolTarget = (target: string) => {
        const key = target.toLowerCase()
        if (seenInTool.has(key)) return
        seenInTool.add(key)
        toolTargets.push({
          target,
          eventId: event.id,
          turnId,
          toolName: event.name,
          agentId: event.agentId,
          attempt: event.attempt,
          createdAt: event.completedAt ?? event.startedAt
        })
        addTurnPath(target)
      }

      if (event.files?.length) {
        for (const f of event.files) {
          if (f.path && isMediaFilePath(f.path)) recordToolTarget(f.path)
        }
      }
      if (event.detail) {
        for (const target of extractToolDetailPaths(event.detail)) recordToolTarget(target)
      }
      if (event.output) {
        for (const target of collectRegexTargets(event.output.slice(0, 16_000))) recordToolTarget(target)
      }
    }
  }

  return { turnPaths, attachments, toolTargets, markdownTargets }
}

// Store absences only. Positive results always go through canonical authorization.
const misses = new Map<string, { until: number; names: Set<string> }>()
const MAX_GALLERY_CACHE = 32
const galleryCache = new Map<string, { extraction: Promise<ExtractedThreadMedia>; items?: ThreadMediaGalleryItem[] }>()

function* resolveExtractedThreadMedia(
  threadId: string,
  workspaceId: string | undefined,
  extracted: ExtractedThreadMedia,
  context: MediaResolveContext,
  resolved?: Map<string, MediaResolveResult>
): Generator<void, ThreadMediaGalleryItem[]> {
  const enrichedContext: MediaResolveContext = {
    ...context,
    turnPaths: [...(context.turnPaths ?? []), ...extracted.turnPaths]
  }
  const items: ThreadMediaGalleryItem[] = []
  const seen = new Set<string>()
  const resolvedTargets = new Set<string>()

  // 1. User-sent image attachments (private oxe-media://attachment/ route)
  for (const att of extracted.attachments) {
    const id = `attachment:${att.id}`
    if (seen.has(id)) continue
    seen.add(id)
    items.push({
      id,
      kind: 'image',
      name: att.name || basename(att.id),
      mediaUrl: buildAttachmentMediaUrl(threadId, att.id),
      thumbUrl: buildAttachmentMediaUrl(threadId, att.id, 160),
      previewUrl: buildAttachmentMediaUrl(threadId, att.id, 720),
      sizeBytes: att.bytes,
      mimeType: att.mimeType,
      source: 'attachment',
      eventId: att.eventId,
      turnId: att.turnId
    })
  }

  const pushResolved = (
    target: string,
    meta: { source: 'tool' | 'markdown'; eventId: string; turnId?: string; toolName?: string; agentId?: string; attempt?: number; createdAt?: number }
  ) => {
    if (resolvedTargets.has(target)) return
    resolvedTargets.add(target)
    const res = resolved ? resolved.get(target) : resolveMediaTarget({ target, threadId, workspaceId }, enrichedContext)
    if (!res?.ok || !res.mediaUrl || !res.fullPath) return
    if (!resolved && !isPathWithinRoots(res.fullPath, context.allowedRoots)) return
    if (res.kind !== 'image' && res.kind !== 'video' && res.kind !== 'audio') return
    const key = process.platform === 'win32' ? res.fullPath.toLowerCase() : res.fullPath
    if (seen.has(key)) return
    seen.add(key)
    items.push({
      id: res.fullPath,
      kind: res.kind,
      name: res.name,
      mediaUrl: res.mediaUrl,
      thumbUrl: res.thumbUrl ?? res.mediaUrl,
      previewUrl: res.previewUrl ?? res.mediaUrl,
      fullPath: res.fullPath,
      relativePath: res.relativePath,
      sizeBytes: res.sizeBytes,
      mimeType: res.mimeType,
      source: meta.source,
      eventId: meta.eventId,
      turnId: meta.turnId,
      ...(meta.agentId !== undefined ? { agentId: meta.agentId } : {}),
      ...(meta.attempt !== undefined ? { attempt: meta.attempt } : {}),
      ...(meta.toolName ? { toolName: meta.toolName } : {}),
      ...(meta.createdAt !== undefined ? { createdAt: meta.createdAt } : {})
    })
  }

  for (const entry of extracted.toolTargets) {
    yield
    pushResolved(entry.target, {
      source: 'tool',
      eventId: entry.eventId,
      turnId: entry.turnId,
      toolName: entry.toolName,
      agentId: entry.agentId,
      attempt: entry.attempt,
      createdAt: entry.createdAt
    })
  }

  for (const entry of extracted.markdownTargets) {
    yield
    pushResolved(entry.target, {
      source: 'markdown',
      eventId: entry.eventId,
      turnId: entry.turnId,
      createdAt: entry.createdAt
    })
  }

  return items
}

/**
 * Builds the deduplicated, chronologically ordered Gallery List for a conversation
 * (powers `< X de Y >` navigation in MediaLightbox and `+N` thumbnail strips in OxeChat).
 */
export function buildThreadMediaGallery(
  threadId: string,
  snapshot: Pick<ThreadSnapshot, 'thread' | 'events'>,
  context: MediaResolveContext
): ThreadMediaGalleryItem[] {
  const extracted = extractThreadMediaFromEvents(snapshot.events)
  const work = resolveExtractedThreadMedia(threadId, snapshot.thread.workspaceId, extracted, context)
  let step = work.next()
  while (!step.done) step = work.next()
  return step.value
}

export function clearThreadMediaGalleryCache(): void {
  galleryCache.clear()
  misses.clear()
}

/**
 * Async variant of buildThreadMediaGallery with bounded LRU caching (MAX_GALLERY_CACHE = 32)
 * and pluggable async extraction (e.g. native daemon with TypeScript fallback).
 */
export async function buildThreadMediaGalleryAsync(
  threadId: string,
  snapshot: Pick<ThreadSnapshot, 'thread' | 'events'>,
  context: MediaResolveContext | (() => MediaResolveContext | Promise<MediaResolveContext>),
  opts?: {
    signal?: AbortSignal
    refresh?: boolean
    cacheKey?: string
    extract?: (events: readonly ThreadEvent[]) => Promise<ExtractedThreadMedia>
  }
): Promise<ThreadMediaGalleryItem[]> {
  const start = performance.now()
  const cacheKey = opts?.cacheKey && JSON.stringify([threadId, opts.cacheKey])
  let entry = cacheKey ? galleryCache.get(cacheKey) : undefined
  if (!entry) {
    const extraction = opts?.extract
      ? opts.extract(snapshot.events)
      : Promise.resolve(extractThreadMediaFromEvents(snapshot.events))
    entry = { extraction }
  }
  if (cacheKey) {
    galleryCache.delete(cacheKey)
    galleryCache.set(cacheKey, entry)
    if (galleryCache.size > MAX_GALLERY_CACHE) galleryCache.delete(galleryCache.keys().next().value!)
  }
  let extracted: ExtractedThreadMedia
  try { extracted = await entry.extraction } catch (error) {
    if (cacheKey && galleryCache.get(cacheKey) === entry) galleryCache.delete(cacheKey)
    throw error
  }
  opts?.signal?.throwIfAborted()
  const rootStart = performance.now()
  perfJournal()?.add('media:extract', rootStart - start)
  const paths = extracted.toolTargets.length || extracted.markdownTargets.length
  const roots = typeof context === 'function' ? (paths ? await context() : { searchRoots: [], allowedRoots: [] }) : context
  const resolveStart = performance.now()
  perfJournal()?.add('media:roots', resolveStart - rootStart)
  const targets = [...extracted.toolTargets, ...extracted.markdownTargets].map(row => row.target)
  const turnPaths = [...(roots.turnPaths ?? []), ...extracted.turnPaths]
  const scope = JSON.stringify([cacheKey, snapshot.thread.workspaceId, roots.searchRoots, roots.allowedRoots, turnPaths])
  const previous = cacheKey && !opts?.refresh ? misses.get(scope) : undefined
  const cached = previous && previous.until > performance.now() ? previous : undefined
  const pending = cached ? targets.filter(name => !cached.names.has(name)) : targets
  const resolved = await resolveBatchAsync(pending, { ...roots, turnPaths }, opts?.signal)
  opts?.signal?.throwIfAborted()
  perfJournal()?.add('media:resolve', performance.now() - resolveStart)
  if (cacheKey && !cached && scope.length < 65536) {
    const names = new Set<string>()
    for (const [name, result] of resolved) {
      if (result.reason === 'not-found' && name.length <= 512 && names.size < 256) names.add(name)
    }
    misses.set(scope, { until: performance.now() + 3000, names })
    if (misses.size > MAX_GALLERY_CACHE) misses.delete(misses.keys().next().value!)
  }
  const work = resolveExtractedThreadMedia(threadId, snapshot.thread.workspaceId, extracted, roots, resolved)
  let step = work.next()
  let deadline = performance.now() + 8
  let count = 0
  while (!step.done) {
    if (++count > 16 || performance.now() >= deadline) {
      await yieldToMain()
      count = 1
      deadline = performance.now() + 8
    }
    step = work.next()
  }
  const items = step.value
  if (entry.items && isDeepStrictEqual(entry.items, items)) return entry.items
  entry.items = items
  return items
}
