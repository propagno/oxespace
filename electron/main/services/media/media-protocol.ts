import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { app } from 'electron'
import { opendir, readFile, realpath, stat as fileStat } from 'node:fs/promises'
import { thumbnail, stopThumbnailDecoder } from './thumbnail'
import type { MediaKind, MediaResolveInput, MediaResolveResult } from '../../../../shared/types/media'

import { MAX_PROJECT_IMAGE_BYTES } from '../../../../shared/types/filesystem'
import { buildMediaUrl, MEDIA_SCHEME } from './media-url'
export { buildMediaUrl, MEDIA_SCHEME } from './media-url'

const THUMB_MIN_WIDTH = 32
const THUMB_MAX_WIDTH = 1600
const MAX_THUMB_ENTRIES = 64
const MAX_THUMB_BYTES = 12 * 1024 * 1024
const RASTER_THUMB_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp'])
const ATTACHMENT_EXTS: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif'
}
const THREAD_ID_RE = /^[a-z0-9-]{1,80}$/i
const ATTACHMENT_ID_RE = /^[a-f0-9]{64}-[a-f0-9]{8}$/

interface ThumbEntry { data: Uint8Array; contentType: string }
const thumbCache = new Map<string, ThumbEntry>()
let thumbCacheBytes = 0

async function readOrBuildThumb(real: string, mtimeMs: number, width: number, signal: AbortSignal): Promise<ThumbEntry | null> {
  const ext = extname(real).toLowerCase()
  if (!RASTER_THUMB_EXTS.has(ext)) return null
  const clamped = Math.max(THUMB_MIN_WIDTH, Math.min(THUMB_MAX_WIDTH, Math.round(width)))
  const key = `${real}|${mtimeMs}|${clamped}`
  const hit = thumbCache.get(key)
  if (hit) {
    thumbCache.delete(key)
    thumbCache.set(key, hit)
    return hit
  }
  try {
    const type = ext === '.png' || ext === '.webp' ? 'image/png' : 'image/jpeg'
    const entry = await thumbnail(key, () => readFile(real, { signal }), clamped, type, signal)
    if (!entry) return null
    if (thumbCache.has(key)) return entry
    if (entry.data.byteLength > MAX_THUMB_BYTES) return entry
    while ((thumbCache.size >= MAX_THUMB_ENTRIES || thumbCacheBytes + entry.data.byteLength > MAX_THUMB_BYTES) && thumbCache.size > 0) {
      const oldestKey = thumbCache.keys().next().value as string
      const oldest = thumbCache.get(oldestKey)
      thumbCache.delete(oldestKey)
      if (oldest) thumbCacheBytes = Math.max(0, thumbCacheBytes - oldest.data.byteLength)
    }
    thumbCache.set(key, entry)
    thumbCacheBytes += entry.data.byteLength
    return entry
  } catch {
    return null
  }
}

export function clearMediaThumbCache(): void {
  thumbCache.clear()
  thumbCacheBytes = 0
}

const IMAGE_MIMES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon'
}

const VIDEO_MIMES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.m4v': 'video/x-m4v'
}

const AUDIO_MIMES: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac'
}

export function mimeTypeForPath(filePath: string): string | undefined {
  const ext = extname(filePath).toLowerCase()
  return IMAGE_MIMES[ext] ?? VIDEO_MIMES[ext] ?? AUDIO_MIMES[ext]
}

export function classifyMediaKind(filePath: string, isDirectory = false): MediaKind {
  if (isDirectory) return 'folder'
  const ext = extname(filePath).toLowerCase()
  if (ext in IMAGE_MIMES) return 'image'
  if (ext in VIDEO_MIMES) return 'video'
  if (ext in AUDIO_MIMES) return 'audio'
  return 'file'
}

export function buildAttachmentMediaUrl(threadId: string, attachmentId: string, width?: number): string {
  const base = `${MEDIA_SCHEME}://attachment/?threadId=${encodeURIComponent(threadId)}&id=${encodeURIComponent(attachmentId)}`
  return width && Number.isFinite(width) ? `${base}&w=${Math.round(width)}` : base
}

export function parseMediaTarget(raw: string): { path: string; isAbs: boolean } | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('\0')) return null
  if (/^file:\/\//i.test(trimmed)) {
    try {
      const converted = fileURLToPath(trimmed)
      return { path: converted, isAbs: true }
    } catch {
      return null
    }
  }
  const stripped = trimmed.replace(/^["'`]|["'`]$/g, '').replace(/[?#].*$/, '')
  if (!stripped) return null
  return { path: stripped, isAbs: isAbsolute(stripped) || /^[A-Za-z]:[\\/]/.test(stripped) }
}

function safeRealpath(target: string): string | null {
  try {
    return realpathSync(target)
  } catch {
    return null
  }
}

export function isPathWithinRoots(candidateRealPath: string, allowedRoots: readonly string[]): string | null {
  const normCandidate = process.platform === 'win32' ? candidateRealPath.toLowerCase() : candidateRealPath
  for (const root of allowedRoots) {
    const realRoot = safeRealpath(root)
    if (!realRoot) continue
    const normRoot = process.platform === 'win32' ? realRoot.toLowerCase() : realRoot
    const rel = relative(normRoot, normCandidate)
    if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) return realRoot
  }
  return null
}

export interface MediaResolveContext {
  /** Ordered roots searched for relative/basename targets: [agentHome?, activeWorkspace?, ...allWorkspacesAndWorktrees, artifactsDir?]. */
  searchRoots: string[]
  /** All roots permitted for direct absolute path access (superset of searchRoots). */
  allowedRoots: string[]
  /** Exact file paths explicitly created/referenced by tool calls in the current conversation. */
  turnPaths?: string[]
}

// Only directory hints live for a batch. An opening always verifies the current canonical path.
async function mediaDirectoryNames(dir: string, signal?: AbortSignal) {
  try {
    const set = new Set<string>()
    for await (const entry of await opendir(dir)) {
      if (signal?.aborted || set.size >= 512) return null
      set.add(entry.name.toLowerCase())
    }
    return set
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? new Set<string>() : null
  }
}

function directoryScope(roots: readonly string[]) {
  const canonical = new Map<string, Promise<string | undefined>>()
  return async (file: string, subset: readonly string[] = roots) => {
    for (const dir of subset) {
      let value = canonical.get(dir)
      if (!value) {
        value = realpath(dir).catch(() => undefined)
        canonical.set(dir, value)
      }
      const root = await value
      if (!root) continue
      const rel = relative(root, file)
      if (!rel.startsWith('..') && !isAbsolute(rel)) return root
    }
    return undefined
  }
}

export async function resolveBatchAsync(
  targets: string[], context: MediaResolveContext, signal?: AbortSignal
): Promise<Map<string, MediaResolveResult>> {
  const results = new Map<string, MediaResolveResult>()
  const within = directoryScope(context.allowedRoots)
  const listings = new Map<string, ReturnType<typeof mediaDirectoryNames>>()
  const allowed = new Set(context.allowedRoots)
  // Directory hints must follow the same access rules as the resulting file.
  // In particular, a screenshots junction may point outside the project.
  const listAllowed = async (dir: string) => {
    const real = await realpath(dir).catch(() => undefined)
    // An explicit root only needs to match its own canonical path. Nested
    // directories (including junctions) still need the full scope check.
    if (!real || !await within(real, allowed.has(dir) ? [dir] : undefined)) return new Set<string>()
    return mediaDirectoryNames(real, signal)
  }
  const listingFor = (dir: string) => {
    let listing = listings.get(dir)
    if (!listing && listings.size < 1024) {
      listing = listAllowed(dir)
      listings.set(dir, listing)
    }
    return listing
  }
  const unique = [...new Set(targets)]
  async function lookup(target: string): Promise<MediaResolveResult> {
    const parsed = parseMediaTarget(target)
    if (!parsed) return { ok: false, kind: 'file', exists: false, name: '', reason: 'invalid' }
    const path = parsed.path
    const missing: MediaResolveResult = { ok: false, kind: classifyMediaKind(path), exists: false,
      name: basename(path), reason: 'not-found', searchedRoots: context.searchRoots }
    async function check(file: string, dir?: string): Promise<MediaResolveResult | undefined> {
      signal?.throwIfAborted()
      const real = await realpath(file).catch(() => undefined)
      if (!real) return
      const root = await within(real, dir ? [dir] : undefined)
      if (dir && !root) return
      if (!root || (dir && !await within(real))) {
        return { ok: false, kind: classifyMediaKind(real), exists: true, outsideScope: true, name: basename(real), reason: 'outside-scope' }
      }
      const info = await fileStat(real).catch(() => undefined)
      if (info) return describeMedia(real, root, info)
    }
    if (parsed.isAbs) return await check(path) ?? { ...missing, fullPath: path }
    const needle = path.replace(/\\/g, '/').toLowerCase()
    for (const file of context.turnPaths ?? []) {
      if (!isAbsolute(file)) continue
      if (file.replace(/\\/g, '/').toLowerCase().endsWith('/' + needle) || basename(file).toLowerCase() === basename(needle)) {
        const hit = await check(file)
        if (hit) return hit
      }
    }
    const bare = !/[\\/]/.test(path)
    const simple = bare && /^[\w.@+-]+$/.test(path)
    for (const [index, root] of context.searchRoots.entries()) {
      // Keep the current project first. After a miss, share a small batch of
      // directory hints across workers but consume candidates in search order.
      if (simple && index % 4 === 1) {
        signal?.throwIfAborted()
        await Promise.all(context.searchRoots.slice(index, index + 4).map(listingFor))
      }
      for (const sub of bare ? ['', 'shots', 'screenshots', 'renders', 'artifacts', 'output', 'tmp'] : ['']) {
        signal?.throwIfAborted()
        const dir = sub ? join(root, sub) : root
        if (simple) {
          const parent = await listingFor(root)
          if (sub && parent && !parent.has(sub)) continue
          const entries = sub ? await listingFor(dir) : parent
          if (entries && !entries.has(needle)) continue
        }
        const hit = await check(resolve(dir, path), root)
        if (hit) return hit
      }
    }
    return missing
  }
  let cursor = 0
  async function worker() {
    while (cursor < unique.length) {
      signal?.throwIfAborted()
      const target = unique[cursor++]
      results.set(target, await lookup(target))
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, unique.length) }, worker))
  return results
}

export function describeMedia(real: string, root: string, stat: import('node:fs').Stats): MediaResolveResult {
  const kind = classifyMediaKind(real, stat.isDirectory())
  const mimeType = stat.isDirectory() ? undefined : mimeTypeForPath(real)
  const relPath = root ? relative(root, real).replace(/\\/g, '/') : basename(real)
  return {
    ok: true,
    kind,
    exists: true,
    name: basename(real),
    fullPath: real,
    relativePath: relPath || basename(real),
    sizeBytes: stat.isDirectory() ? undefined : stat.size,
    mimeType,
    ...(kind === 'image'
      ? {
          mediaUrl: buildMediaUrl(real),
          thumbUrl: buildMediaUrl(real, 160),
          previewUrl: buildMediaUrl(real, 720)
        }
      : kind === 'video' || kind === 'audio'
        ? { mediaUrl: buildMediaUrl(real) }
        : {})
  }
}

export function resolveMediaTarget(input: MediaResolveInput, context: MediaResolveContext): MediaResolveResult {
  const parsed = parseMediaTarget(input.target)
  if (!parsed) return { ok: false, kind: 'file', exists: false, name: '', reason: 'invalid' }

  const finalize = (candidate: string, matchedRoot: string | null): MediaResolveResult => {
    const real = safeRealpath(candidate)
    if (!real) return { ok: false, kind: classifyMediaKind(candidate), exists: false, name: basename(candidate), reason: 'not-found', searchedRoots: context.searchRoots }
    const root = matchedRoot ?? isPathWithinRoots(real, context.allowedRoots)
    // Mentions and tool output aid discovery, but cannot authorize a file.
    if (!root) {
      return { ok: false, kind: classifyMediaKind(real), exists: true, outsideScope: true, name: basename(real), reason: 'outside-scope' }
    }
    const stat = statSync(real)
    return describeMedia(real, root, stat)
  }

  // 1. Absolute or file:// path: validate directly against allowlist (never discard directory).
  if (parsed.isAbs) {
    if (!existsSync(parsed.path)) {
      return { ok: false, kind: classifyMediaKind(parsed.path), exists: false, name: basename(parsed.path), fullPath: parsed.path, reason: 'not-found', searchedRoots: context.searchRoots }
    }
    return finalize(parsed.path, null)
  }

  // 2. Relative path or bare basename: first check exact matches emitted by tool calls in the conversation.
  const needle = parsed.path.replace(/\\/g, '/').toLowerCase()
  const needleBase = basename(parsed.path).toLowerCase()
  if (context.turnPaths?.length) {
    for (const candidate of context.turnPaths) {
      const norm = candidate.replace(/\\/g, '/').toLowerCase()
      if ((norm.endsWith(`/${needle}`) || basename(candidate).toLowerCase() === needleBase) && existsSync(candidate)) {
        return finalize(candidate, null)
      }
    }
  }

  // 3. Search ordered roots (agentHome, activeWorkspace, all registered workspaces/worktrees, artifacts).
  for (const root of context.searchRoots) {
    const joined = resolve(root, parsed.path)
    if (existsSync(joined)) {
      const matched = isPathWithinRoots(safeRealpath(joined) ?? joined, [root])
      if (matched) return finalize(joined, matched)
    }
    // Common screenshot/artifact subdirs when only a bare filename was written.
    if (!parsed.path.includes('/') && !parsed.path.includes('\\')) {
      for (const sub of ['shots', 'screenshots', 'renders', 'artifacts', 'output', 'tmp']) {
        const subJoined = join(root, sub, parsed.path)
        if (existsSync(subJoined)) {
          const matched = isPathWithinRoots(safeRealpath(subJoined) ?? subJoined, [root])
          if (matched) return finalize(subJoined, matched)
        }
      }
    }
  }

  return { ok: false, kind: classifyMediaKind(parsed.path), exists: false, name: basename(parsed.path), reason: 'not-found', searchedRoots: context.searchRoots }
}

function resolveAttachmentDiskPath(attachmentsRoot: string, threadId: string, id: string): { fullPath: string; mimeType: string } | null {
  if (!THREAD_ID_RE.test(threadId) || !ATTACHMENT_ID_RE.test(id)) return null
  const dir = resolve(attachmentsRoot, threadId)
  const base = resolve(attachmentsRoot)
  const rel = relative(base, dir)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
  const metaPath = join(dir, `${id}.json`)
  if (!existsSync(metaPath)) return null
  try {
    const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as { id?: string; mimeType?: string }
    if (meta.id !== id || !meta.mimeType || !(meta.mimeType in ATTACHMENT_EXTS)) return null
    const filePath = join(dir, `${id}${ATTACHMENT_EXTS[meta.mimeType]}`)
    const real = safeRealpath(filePath)
    if (!real || !isPathWithinRoots(real, [attachmentsRoot])) return null
    return { fullPath: real, mimeType: meta.mimeType }
  } catch {
    return null
  }
}

/**
 * Builds the handler for the already registered `oxe-media://` protocol with:
 * - HTTP 200/206 byte-range streaming for video/audio
 * - On-the-fly `?w=N` thumbnail resizing with bounded LRU cache
 * - Private `oxe-media://attachment/?threadId=...&id=...` serving for thread attachments
 * - Strict allowlist enforcement
 */
export function createMediaHandler(getAllowedRoots: () => string[], attachmentsRoot?: string) {
  app?.once('will-quit', stopThumbnailDecoder)
  return async (request: Request): Promise<Response> => {
    try {
      const url = new URL(request.url)
      let real: string | null = null
      let overrideContentType: string | undefined

      if (url.hostname === 'attachment') {
        if (!attachmentsRoot) return new Response('Attachment store unavailable', { status: 404 })
        const threadId = url.searchParams.get('threadId') ?? ''
        const id = url.searchParams.get('id') ?? ''
        const resolved = resolveAttachmentDiskPath(attachmentsRoot, threadId, id)
        if (!resolved) return new Response('Not found', { status: 404 })
        real = resolved.fullPath
        overrideContentType = resolved.mimeType
      } else {
        const rawPath = url.searchParams.get('path')
        if (!rawPath || rawPath.includes('\0')) return new Response('Invalid media path', { status: 400 })
        real = await realpath(rawPath).catch(() => null)
        if (!real) return new Response('Not found', { status: 404 })
        if (!await directoryScope(getAllowedRoots())(real)) return new Response('Forbidden', { status: 403 })
      }

      const stat = await fileStat(real)
      if (!stat.isFile()) return new Response('Not a file', { status: 400 })
      const contentType = overrideContentType ?? mimeTypeForPath(real) ?? 'application/octet-stream'

      if (url.searchParams.get('chatImage') === '1' &&
          (stat.size > MAX_PROJECT_IMAGE_BYTES || !/^image\/(png|jpeg|gif|webp)$/.test(contentType))) {
        return new Response('Invalid project image', { status: 413 })
      }
      const widthParam = url.searchParams.get('w')
      if (widthParam && !request.headers.get('range')) {
        const parsedWidth = Number.parseInt(widthParam, 10)
        if (Number.isFinite(parsedWidth) && parsedWidth >= THUMB_MIN_WIDTH) {
          const thumb = stat.size <= MAX_PROJECT_IMAGE_BYTES ? await readOrBuildThumb(real, stat.mtimeMs, parsedWidth, request.signal) : null
          if (thumb) {
            return new Response(new Uint8Array(thumb.data), {
              status: 200,
              headers: {
                'Content-Type': thumb.contentType,
                'Content-Length': String(thumb.data.byteLength),
                'Cache-Control': 'private, max-age=300'
              }
            })
          }
        }
      }

      const total = stat.size
      const rangeHeader = request.headers.get('range')
      if (rangeHeader) {
        const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim())
        if (!match) return new Response('Invalid range', { status: 416, headers: { 'Content-Range': `bytes */${total}` } })
        const start = match[1] ? Number.parseInt(match[1], 10) : Math.max(0, total - Number.parseInt(match[2] || '0', 10))
        const end = match[2] ? Math.min(total - 1, Number.parseInt(match[2], 10)) : total - 1
        if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
          return new Response('Range not satisfiable', { status: 416, headers: { 'Content-Range': `bytes */${total}` } })
        }
        const chunkSize = end - start + 1
        const stream = Readable.toWeb(createReadStream(real, { start, end })) as ReadableStream
        return new Response(stream, {
          status: 206,
          headers: {
            'Content-Type': contentType,
            'Content-Length': String(chunkSize),
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'private, max-age=60'
          }
        })
      }
      const stream = Readable.toWeb(createReadStream(real)) as ReadableStream
      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(total),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'private, max-age=60'
        }
      })
    } catch {
      return new Response('Media read failed', { status: 500 })
    }
  }
}
