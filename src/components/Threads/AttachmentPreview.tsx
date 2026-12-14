import { ImageOff } from 'lucide-react'
import { useState } from 'react'

export function attachmentMediaUrl(threadId: string, attachmentId: string, width?: number): string {
  const base = `oxe-media://attachment/?threadId=${encodeURIComponent(threadId)}&id=${encodeURIComponent(attachmentId)}`
  return width ? `${base}&w=${width}` : base
}

/** Retry only the original from the same attachment store. Never unpack a filesystem path. */
export function AttachmentPreview({ src, original, name, hover }: {
  src: string; original: string; name: string; hover?: boolean
}) {
  const [failed, setFailed] = useState<string>()
  const url = failed === src ? original : src
  if (failed === original) return <ImageOff role="img" aria-label={name} size={18} />
  return <img key={url} src={url} alt={name} loading={hover ? 'eager' : 'lazy'} decoding="async"
    className={hover ? 'thread-attachment-hover-img' : undefined} onError={() => setFailed(url)} />
}
