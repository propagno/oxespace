export type MediaKind = 'image' | 'video' | 'audio' | 'file' | 'folder'

export const MEDIA_IPC = {
  resolve: 'media:resolve',
  importTemporaryImage: 'media:import-temporary-image',
  resolveBatch: 'media:resolve-batch',
  threadGallery: 'media:thread-gallery',
  revealInFolder: 'media:reveal-in-folder',
  openExternal: 'media:open-external',
  copyImage: 'media:copy-image',
  saveAs: 'media:save-as'
} as const

export interface MediaResolveInput {
  target: string
  workspaceId?: string
  threadId?: string
  agentSlug?: string
}

export interface MediaResolveBatchInput {
  targets: string[]
  workspaceId?: string
  threadId?: string
  agentSlug?: string
}

export interface MediaResolveResult {
  ok: boolean
  mediaUrl?: string
  thumbUrl?: string
  previewUrl?: string
  kind: MediaKind
  exists: boolean
  outsideScope?: boolean
  canImport?: boolean
  name: string
  relativePath?: string
  fullPath?: string
  sizeBytes?: number
  mimeType?: string
  reason?: 'outside-scope' | 'not-found' | 'invalid'
  searchedRoots?: string[]
}

export type ThreadMediaSource = 'attachment' | 'tool' | 'markdown'

export interface ThreadMediaGalleryItem {
  id: string
  kind: 'image' | 'video' | 'audio'
  name: string
  mediaUrl: string
  thumbUrl: string
  previewUrl: string
  fullPath?: string
  relativePath?: string
  sizeBytes?: number
  mimeType?: string
  source: ThreadMediaSource
  turnId?: string
  eventId?: string
  toolName?: string
  agentId?: string
  attempt?: number
  createdAt?: number
}

export interface MediaApi {
  importTemporaryImage(input: { threadId: string; target: string }): Promise<MediaResolveResult | null>
  resolve(input: MediaResolveInput): Promise<MediaResolveResult>
  resolveBatch(input: MediaResolveBatchInput): Promise<Record<string, MediaResolveResult>>
  threadGallery(threadId: string, reader?: string, action?: 'refresh' | 'cancel'): Promise<ThreadMediaGalleryItem[]>
  revealInFolder(fullPath: string): Promise<boolean>
  openExternal(fullPath: string): Promise<boolean>
  copyImage(fullPath: string): Promise<boolean>
  saveAs(fullPath: string): Promise<string | null>
}
