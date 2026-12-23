import type { BrowserPreviewDownload } from '../../../../shared/types/browser-preview'

export type PreviewDownloadObserver = (ownerWebContentsId: number | undefined, record: BrowserPreviewDownload) => void

let downloadObserver: PreviewDownloadObserver | null = null

export function setPreviewDownloadObserver(observer: PreviewDownloadObserver | null): void {
  downloadObserver = observer
}

export function notifyPreviewDownload(ownerWebContentsId: number | undefined, record: BrowserPreviewDownload): void {
  downloadObserver?.(ownerWebContentsId, record)
}
