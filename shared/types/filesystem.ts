export type FileTreeNodeType = 'file' | 'directory'

export interface FileTreeNode {
  name: string
  relativePath: string
  type: FileTreeNodeType
  size: number | null
  children?: FileTreeNode[]
}

export interface FileSystemListTreeInput { workspaceId: string; rootPath: string; relativePath?: string }
/** What is at a path under the root: a missing path (or one that leaves the root) is an answer, never an error. */
export type FileProbeKind = 'file' | 'directory' | 'missing'
/** Up to FILE_PROBE_MAX_PATHS paths, relative to the root, looked at in one call (terminal and chat path links). */
export interface FileSystemProbePathsInput { workspaceId: string; rootPath: string; relativePaths: string[] }
export const FILE_PROBE_MAX_PATHS = 64
export interface FileSystemReadFileInput { workspaceId: string; rootPath: string; relativePath: string }
export interface FileSystemReadFileResult { relativePath: string; content: string; size: number; mtimeMs: number }
export interface FileSystemWriteFileInput { workspaceId: string; rootPath: string; relativePath: string; content: string }
export interface FileSystemWriteFileResult { relativePath: string; size: number; mtimeMs: number }
export interface FileSystemWatchFileInput { workspaceId: string; rootPath: string; relativePath: string }
export interface FileSystemUnwatchFileInput { watchId: string }
export interface FileSystemWatchFileResult { watchId: string }
export interface FileSystemFileChangedEvent { watchId: string; workspaceId: string; relativePath: string; content: string; size: number; mtimeMs: number }

/** Binary read for rich previews (#10): images/PDF are returned base64-encoded
 *  so the renderer can build a `data:` URI — the CSP allows data: for img/font
 *  but not file:, and the text readFile would corrupt binary content. */
export const MAX_PROJECT_IMAGE_BYTES = 6 * 1024 * 1024
export interface FileSystemReadBinaryInput {
  workspaceId: string
  rootPath: string
  relativePath: string
  /** Request a scoped preview, or a size-limited legacy fallback for older clients. */
  chatImage?: 'preview' | 'inline'
}
export interface FileSystemReadBinaryResult {
  relativePath: string
  /** When present, base64 is empty and the local media handler rechecks access on use. */
  previewUrl?: string
  /** Base64 payload (no data: prefix). */
  base64: string
  /** Sniffed from the extension, e.g. `image/png`, `application/pdf`. */
  mimeType: string
  size: number
  mtimeMs: number
}

export interface FileSystemApi {
  listTree(input: FileSystemListTreeInput): Promise<FileTreeNode[]>
  /** One kind per path, in order: the cheap existence check for links (no directory listing, no thrown ENOENT). */
  probePaths(input: FileSystemProbePathsInput): Promise<FileProbeKind[]>
  readFile(input: FileSystemReadFileInput): Promise<FileSystemReadFileResult>
  readBinary(input: FileSystemReadBinaryInput): Promise<FileSystemReadBinaryResult>
  watchFile(input: FileSystemWatchFileInput): Promise<FileSystemWatchFileResult>
  unwatchFile(input: FileSystemUnwatchFileInput): Promise<void>
  onFileChanged(listener: (event: FileSystemFileChangedEvent) => void): () => void
}
