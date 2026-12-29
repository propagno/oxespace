import { createHash } from 'node:crypto'
import { app, session, type DownloadItem, type Session, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import { GUEST_PROBE_ARGUMENT } from '../../../shared/types/design-mode'
import type { BrowserPreviewDownload } from '../../../shared/types/browser-preview'
import { maskPreviewUrl } from './browser-preview/preview-observe'
import { notifyPreviewDownload } from './browser-preview/preview-downloads'

export const WEB_PREVIEW_PARTITION_PREFIX = 'oxe-webpreview-'

/** Executable/script extensions that preview pages may never silently write to disk. */
export const BLOCKED_PREVIEW_DOWNLOAD_EXTENSIONS = new Set([
  '.exe', '.bat', '.cmd', '.com', '.msi', '.msp', '.ps1', '.psm1',
  '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.scr', '.hta',
  '.lnk', '.reg', '.pif', '.cpl', '.dll', '.sys', '.drv',
  '.sh', '.bash', '.zsh', '.command', '.app', '.dmg', '.pkg', '.deb', '.rpm', '.jar', '.apk'
])

export function sanitizeDownloadFilename(suggested: string): string {
  const leaf = basename(String(suggested || '').replace(/\\/g, '/'))
    .replace(/[\0-\x1f<>:"/\\|?*]+/g, '_')
    .replace(/^\.+/, '')
    .trim()
  const bounded = leaf.slice(0, 120).trim()
  return bounded || 'download'
}

export function isBlockedDownloadExtension(filename: string): boolean {
  const ext = extname(filename).toLowerCase()
  return Boolean(ext && BLOCKED_PREVIEW_DOWNLOAD_EXTENSIONS.has(ext))
}

/** Allocates a collision-free save path strictly confined inside `downloadsDir`. */
export function allocateDownloadPath(downloadsDir: string, rawFilename: string): string {
  const safeName = sanitizeDownloadFilename(rawFilename)
  const resolvedDir = resolve(downloadsDir)
  mkdirSync(resolvedDir, { recursive: true })
  const ext = extname(safeName)
  const stem = ext ? safeName.slice(0, -ext.length) : safeName
  for (let index = 0; index < 1000; index += 1) {
    const candidateName = index === 0 ? safeName : `${stem} (${index})${ext}`
    const candidatePath = resolve(join(resolvedDir, candidateName))
    if (!candidatePath.startsWith(resolvedDir)) continue
    if (!existsSync(candidatePath)) return candidatePath
  }
  return resolve(join(resolvedDir, `${stem}-${randomUUID().slice(0, 8)}${ext}`))
}

/**
 * B12, E2E only: arms the guest preload's probe (GUEST_PROBE_ARGUMENT) so e2e/ipc-sender-guard.spec.ts can call
 * channels from a real guest. Empty on a packaged build, whatever the environment says, and empty unless the run
 * sets OXESPACE_E2E_GUEST_PROBE=1. Nothing else about the guest changes: its iframes still get no preload.
 */
export function guestProbeWebPreferences(env: NodeJS.ProcessEnv = process.env, packaged = app.isPackaged): Pick<Electron.WebPreferences, 'additionalArguments'> {
  if (packaged || env.OXESPACE_E2E_GUEST_PROBE !== '1') return {}
  return { additionalArguments: [GUEST_PROBE_ARGUMENT] }
}
const securedPreviewSessions = new WeakSet<Session>()

/** Temporary and opt-in saved profiles have deny-by-default permissions, no Referer, and safe non-executable downloads. */
export function securePreviewSession(previewSession: Session): void {
  if (securedPreviewSessions.has(previewSession)) return
  securedPreviewSessions.add(previewSession)
  previewSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  previewSession.setPermissionCheckHandler(() => false)
  previewSession.on('will-download', (event, item: DownloadItem, webContents: WebContents) => {
    const suggested = typeof item?.getFilename === 'function' ? item.getFilename() : ''
    const safeName = sanitizeDownloadFilename(suggested)
    if (isBlockedDownloadExtension(safeName)) {
      event.preventDefault()
      return
    }
    let downloadsDir: string
    try { downloadsDir = app.getPath('downloads') } catch { downloadsDir = '' }
    if (!downloadsDir) {
      event.preventDefault()
      return
    }
    const savePath = allocateDownloadPath(downloadsDir, safeName)
    item.setSavePath(savePath)
    const id = randomUUID()
    const startedAt = Date.now()
    const ownerWebContentsId = typeof webContents?.id === 'number' ? webContents.id : undefined
    const makeRecord = (state: BrowserPreviewDownload['state'], completedAt: number | null): BrowserPreviewDownload => ({
      id,
      filename: basename(savePath),
      savePath,
      url: maskPreviewUrl(typeof item.getURL === 'function' ? item.getURL() : ''),
      mimeType: typeof item.getMimeType === 'function' ? item.getMimeType() : '',
      totalBytes: typeof item.getTotalBytes === 'function' ? item.getTotalBytes() : 0,
      receivedBytes: typeof item.getReceivedBytes === 'function' ? item.getReceivedBytes() : 0,
      state,
      startedAt,
      completedAt
    })
    notifyPreviewDownload(ownerWebContentsId, makeRecord('progressing', null))
    item.on('updated', (_e, state) => {
      notifyPreviewDownload(ownerWebContentsId, makeRecord(state === 'interrupted' ? 'interrupted' : 'progressing', null))
    })
    item.once('done', (_e, state) => {
      const mapped: BrowserPreviewDownload['state'] =
        state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'interrupted'
      notifyPreviewDownload(ownerWebContentsId, makeRecord(mapped, Date.now()))
    })
  })
  previewSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const requestHeaders = { ...details.requestHeaders }
    delete requestHeaders.Referer
    delete requestHeaders.referer
    callback({ requestHeaders })
  })
}

export function previewSessionFor(ownerKey: string, savedWorkspaceId?: string): Session {
  if (!/^[a-zA-Z0-9:-]{1,100}$/.test(ownerKey)) throw new Error('Invalid browser owner')
  const persistent = savedWorkspaceId && createHash('sha256').update(JSON.stringify([savedWorkspaceId,ownerKey])).digest('hex')
  const previewSession = session.fromPartition(persistent ? 'persist:oxe-browser-v1-' + persistent : `${WEB_PREVIEW_PARTITION_PREFIX}${ownerKey}`)
  securePreviewSession(previewSession)
  return previewSession
}

const popupListeners = new WeakMap<WebContents,(url:string)=>void>()
export function onPreviewPopup(guest:WebContents, notify:(url:string)=>void) {
  popupListeners.set(guest,notify)
}

export function securePreviewGuest(guest: WebContents): void {
  // A page cannot silently escape the embedded browser. The user's explicit
  // "Open in browser" control is the only route to the system browser.
  guest.setWindowOpenHandler(({url,postBody}) => {
    const listener=popupListeners.get(guest)
    if (listener && !postBody && url.length<=2048) {
      const target=URL.parse(url)
      if (target && /^https?:$/.test(target.protocol) && !target.username && !target.password &&
          !target.search && !target.hash && target.origin===URL.parse(guest.getURL())?.origin) listener(target.href)
    }
    return {action:'deny'}
  })
}
