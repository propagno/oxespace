export type MediaKind = 'image' | 'video' | 'audio'

export interface ResolvedMediaInfo {
  ok: boolean
  mediaUrl?: string
  thumbUrl?: string
  previewUrl?: string
  kind?: MediaKind | 'file' | 'folder'
  exists?: boolean
  outsideScope?: boolean
  canImport?: boolean
  reason?: 'outside-scope' | 'not-found' | 'invalid'
  name?: string
  relativePath?: string
  fullPath?: string
  sizeBytes?: number
  mimeType?: string
  width?: number
  height?: number
  durationSec?: number
  error?: string
}

export interface OxeMediaBridge {
  importTemporaryImage?: (input: { threadId: string; target: string }) => Promise<ResolvedMediaInfo | null>
  resolve?: (input: { target: string; workspaceId?: string; threadId?: string; agentSlug?: string }) => Promise<ResolvedMediaInfo>
  resolveBatch?: (input: { targets: string[]; workspaceId?: string; threadId?: string; agentSlug?: string }) => Promise<Record<string, ResolvedMediaInfo>>
  revealInFolder?: (fullPath: string) => Promise<boolean | void>
  openExternal?: (fullPath: string) => Promise<boolean | void>
  copyImage?: (fullPath: string) => Promise<boolean | void>
  saveAs?: (fullPath: string) => Promise<string | null | void>
}

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'avif'])
const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'mkv', 'm4v'])
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'm4a'])

export function getMediaBridge(): OxeMediaBridge | undefined {
  return (window as unknown as { oxe?: { media?: OxeMediaBridge } }).oxe?.media
}

export function extractLocalFilePath(href: string): string | null {
  const trimmed = href.trim()
  if (!trimmed) return null
  if (/^file:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed)
      let decoded = decodeURIComponent(url.pathname)
      if (/^\/[A-Za-z]:\//.test(decoded)) decoded = decoded.slice(1)
      return decoded
    } catch {
      return trimmed.replace(/^file:\/\/\/?/i, '')
    }
  }
  return null
}

export function detectMediaKind(pathOrHref: string): MediaKind | null {
  const clean = pathOrHref.split(/[?#]/)[0] ?? ''
  const dot = clean.lastIndexOf('.')
  if (dot < 0) return null
  const ext = clean.slice(dot + 1).toLowerCase()
  if (IMAGE_EXTS.has(ext)) return 'image'
  if (VIDEO_EXTS.has(ext)) return 'video'
  if (AUDIO_EXTS.has(ext)) return 'audio'
  return null
}

export function fileBasename(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? filePath
}

export function formatMediaBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function formatTimecode(seconds?: number): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '00:00'
  const mins = Math.floor(seconds / 60)
  const secs = Math.floor(seconds % 60)
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}
