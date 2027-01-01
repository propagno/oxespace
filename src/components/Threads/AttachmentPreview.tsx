import { useTranslation } from 'react-i18next'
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
  const { t } = useTranslation('thread')
  const [failed, setFailed] = useState<string>()
  const url = failed === src ? original : src
  if (failed === original) {
    const message = t('header.previewUnavailable', { name })
    return hover ? <span role="status">{message}</span>
      : <span title={message}><ImageOff role="img" aria-label={name} aria-description={message} size={18} /></span>
  }
  return <img key={url} src={url} alt={name} loading={hover ? 'eager' : 'lazy'} decoding="async"
    className={hover ? 'thread-attachment-hover-img' : undefined} onError={() => setFailed(url)} />
}
