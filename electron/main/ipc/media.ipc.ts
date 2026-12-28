import { resolveBatchAsync } from '../services/media/media-search'
import { copyFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { clipboard as electronClipboard, dialog, ipcMain, nativeImage, shell } from 'electron'
import { MEDIA_IPC, type MediaResolveBatchInput, type MediaResolveInput, type MediaResolveResult, type ThreadMediaGalleryItem } from '../../../shared/types/media'
import type { ThreadEvent } from '../../../shared/types/thread'
import { isPathWithinRoots, resolveMediaTarget, type MediaResolveContext } from '../services/media/media-protocol'
import { extractThreadMediaFromEvents, type ExtractedThreadMedia } from '../services/media/thread-media-index'
import { extractThreadMediaNative } from '../services/terminal/oxed-wave2-clients'

const MAX_BATCH_TARGETS = 200

/**
 * Extracts thread media from events using the native oxed daemon when available,
 * falling back seamlessly to the synchronous TypeScript extractor.
 */
export async function extractThreadMediaWithNativeFallback(
  events: readonly ThreadEvent[]
): Promise<ExtractedThreadMedia> {
  // The current native extractor omits agent and attempt. Preserve this
  // provenance before crossing IPC whenever a tool has that scope.
  if (events.some(event => event.type === 'tool' && (event.agentId !== undefined || event.attempt !== undefined))) {
    return extractThreadMediaFromEvents(events)
  }
  const native = await extractThreadMediaNative(events)
  if (
    native?.ok &&
    Array.isArray(native.turnPaths) &&
    Array.isArray(native.attachments) &&
    Array.isArray(native.toolTargets) &&
    Array.isArray(native.markdownTargets)
  ) {
    return {
      turnPaths: native.turnPaths,
      attachments: native.attachments,
      toolTargets: native.toolTargets,
      markdownTargets: native.markdownTargets
    }
  }
  return extractThreadMediaFromEvents(events)
}

export interface MediaIpcHost {
  images: import('../services/conversation/thread-attachments').TemporaryImages
  hasThread(id: string): Promise<boolean>
  resolveContext(input: MediaResolveInput): Promise<MediaResolveContext> | MediaResolveContext
  threadGallery?(threadId: string, signal?: AbortSignal, refresh?: boolean): Promise<ThreadMediaGalleryItem[]> | ThreadMediaGalleryItem[]
  allowedRoots(): string[]
}

function assertAllowed(fullPath: unknown, allowedRoots: string[]): string {
  if (typeof fullPath !== 'string' || !fullPath || fullPath.includes('\0')) throw new Error('Invalid media path')
  const matched = isPathWithinRoots(fullPath, allowedRoots)
  if (!matched) throw new Error('Path outside allowed OXESpace roots')
  return fullPath
}

export function registerMediaIpc(host: MediaIpcHost): void {
  ipcMain.handle(MEDIA_IPC.importTemporaryImage, async (_event, raw: unknown) => {
    const { threadId, target } = (raw ?? {}) as Partial<MediaResolveInput>
    if (typeof threadId !== 'string' || typeof target !== 'string' ||
        await host.images.lookup(threadId, target) === undefined || !await host.hasThread(threadId)) {
      throw Error('Invalid temporary image request')
    }
    // No renderer-provided directory is opened automatically.
    const selection = await dialog.showOpenDialog({ properties: ['openFile'], filters: [
      { name: basename(target), extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }
    ] })
    if (selection.canceled || !selection.filePaths[0]) return null
    if (!await host.hasThread(threadId)) throw Error('Conversation unavailable')
    const path = await host.images.importSelected(threadId, target, selection.filePaths[0])
    const result = resolveMediaTarget({ target: path }, await host.resolveContext({ threadId, target }))
    return { ...result, name: basename(target) }
  })

  ipcMain.handle(MEDIA_IPC.resolve, async (_event, raw: unknown) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid media resolve input')
    const candidate = raw as Partial<MediaResolveInput> & { path?: unknown }
    const target = typeof candidate.target === 'string' ? candidate.target : typeof candidate.path === 'string' ? candidate.path : ''
    if (!target) throw new Error('target is required')
    const input: MediaResolveInput = {
      target,
      ...(typeof candidate.workspaceId === 'string' ? { workspaceId: candidate.workspaceId } : {}),
      ...(typeof candidate.threadId === 'string' ? { threadId: candidate.threadId } : {}),
      ...(typeof candidate.agentSlug === 'string' ? { agentSlug: candidate.agentSlug } : {})
    }
    const context = await host.resolveContext(input)
    const result = (await resolveBatchAsync([input.target], context)).get(input.target)!
    if (!result.ok && input.threadId) {
      const saved = await host.images.lookup(input.threadId, target)
      if (saved) return { ...resolveMediaTarget({ target: saved }, context), name: basename(target) }
      if (saved === null && result.outsideScope) return { ...result, canImport: true }
    }
    return result
  })

  ipcMain.handle(MEDIA_IPC.resolveBatch, async (_event, raw: unknown) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid media batch input')
    const candidate = raw as Partial<MediaResolveBatchInput>
    if (!Array.isArray(candidate.targets)) throw new Error('targets array is required')
    const uniqueTargets = [...new Set(candidate.targets.filter((t): t is string => typeof t === 'string' && t.trim().length > 0))].slice(0, MAX_BATCH_TARGETS)
    if (uniqueTargets.length === 0) return {} as Record<string, MediaResolveResult>
    const baseInput: MediaResolveInput = {
      target: uniqueTargets[0],
      ...(typeof candidate.workspaceId === 'string' ? { workspaceId: candidate.workspaceId } : {}),
      ...(typeof candidate.threadId === 'string' ? { threadId: candidate.threadId } : {}),
      ...(typeof candidate.agentSlug === 'string' ? { agentSlug: candidate.agentSlug } : {})
    }
    const context = await host.resolveContext(baseInput)
    return Object.fromEntries(await resolveBatchAsync(uniqueTargets, context))
  })

  const readers = new Map<string, AbortController>()
  ipcMain.handle(MEDIA_IPC.threadGallery, async (event, threadId: unknown, reader?: unknown, action?: unknown) => {
    if (typeof threadId !== 'string' || !threadId.trim()) throw new Error('threadId is required')
    if (!host.threadGallery) return [] as ThreadMediaGalleryItem[]
    if (reader === undefined && action === undefined) return host.threadGallery(threadId.trim())
    if (typeof reader !== 'string' || !/^[a-z0-9-]{1,64}$/i.test(reader) ||
      (action !== undefined && action !== 'refresh' && action !== 'cancel')) throw new Error('Invalid gallery request')
    const key = event.sender.id + ':' + reader
    readers.get(key)?.abort()
    if (action === 'cancel') return []
    if (readers.size >= 64) throw new Error('Too many gallery readers')
    const controller = new AbortController()
    readers.set(key, controller)
    try { return await host.threadGallery(threadId.trim(), controller.signal, action === 'refresh') }
    finally { if (readers.get(key) === controller) readers.delete(key) }
  })

  ipcMain.handle(MEDIA_IPC.revealInFolder, (_event, fullPath: unknown) => {
    const safe = assertAllowed(fullPath, host.allowedRoots())
    shell.showItemInFolder(safe)
    return true
  })

  ipcMain.handle(MEDIA_IPC.openExternal, async (_event, fullPath: unknown) => {
    const safe = assertAllowed(fullPath, host.allowedRoots())
    const err = await shell.openPath(safe)
    return err === ''
  })

  ipcMain.handle(MEDIA_IPC.copyImage, async (_event, fullPath: unknown) => {
    const safe = assertAllowed(fullPath, host.allowedRoots())
    const img = nativeImage.createFromPath(safe)
    if (img.isEmpty()) return false
    const legacy = electronClipboard as unknown as { writeImage?: (image: Electron.NativeImage) => void }
    if (typeof legacy.writeImage === 'function') {
      legacy.writeImage(img)
      return true
    }
    const png = img.toPNG()
    await electronClipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) }) as unknown as Electron.ClipboardItem])
    return true
  })

  ipcMain.handle(MEDIA_IPC.saveAs, async (_event, fullPath: unknown) => {
    const safe = assertAllowed(fullPath, host.allowedRoots())
    const result = await dialog.showSaveDialog({ defaultPath: basename(safe) })
    if (result.canceled || !result.filePath) return null
    await copyFile(safe, result.filePath)
    return result.filePath
  })
}
