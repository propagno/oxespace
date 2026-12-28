import { lazy, Suspense, useContext, useEffect, useState, type ReactElement } from 'react'
import { Film, Image as ImageIcon, Music, ShieldAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ThreadMediaGalleryItem } from '../../../shared/types/media'
import { Button } from '../../ui'
import { PathScopeContext } from '../PathMenu/PathLink'
import { useThreadMediaGallery } from './ThreadMediaGalleryContext'
import {
  fileBasename,
  formatMediaBytes,
  getMediaBridge,
  type MediaKind,
  type ResolvedMediaInfo
} from './mediaTypes'
import styles from './Media.module.css'

const MediaLightbox = lazy(() => import('./MediaLightbox').then(m => ({ default: m.MediaLightbox })))

export interface MediaCardProps {
  filePath: string
  kind: MediaKind
  label?: string
  showPreview?: boolean
  threadId?: string
}

export function MediaCard(props: MediaCardProps): ReactElement {
  const scope = useContext(PathScopeContext)
  const key = JSON.stringify([scope?.workspaceId, props.threadId, props.filePath, props.kind])
  return <MediaReference key={key} {...props} workspaceId={scope?.workspaceId} />
}

function MediaReference({ filePath, kind, label, threadId, workspaceId, showPreview }: MediaCardProps & { workspaceId?: string }): ReactElement {
  const { t } = useTranslation('thread')
  const gallery = useThreadMediaGallery()
  const [resolved, setResolved] = useState<ResolvedMediaInfo | null>()
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const [thumbnailFailed, setThumbnailFailed] = useState(false)
  const [importState, setImportState] = useState<'idle' | 'busy' | 'error'>('idle')
  const bridge = getMediaBridge()
  const loading = Boolean(bridge?.resolve && resolved === undefined)

  useEffect(() => {
    if (!bridge?.resolve) return
    let live = true
    void bridge
      .resolve({ target: filePath, ...(threadId ? { threadId } : {}), ...(workspaceId ? { workspaceId } : {}) })
      .then(info => { if (live) setResolved(info) })
      .catch(() => { if (live) setResolved(null) })
    return () => { live = false }
  }, [bridge, filePath, threadId, workspaceId])

  const displayName = resolved?.name || fileBasename(filePath) || label || filePath
  const fullPath = resolved?.fullPath || filePath
  const isOutsideScope = Boolean(resolved?.outsideScope || resolved?.reason === 'outside-scope')
  const mediaUrl = !isOutsideScope && resolved?.ok ? resolved.mediaUrl : undefined
  const canImport = Boolean(threadId && resolved?.canImport && bridge?.importTemporaryImage)
  const importImage = async () => {
    if (!threadId || !bridge?.importTemporaryImage || importState === 'busy') return
    setImportState('busy')
    try {
      const result = await bridge.importTemporaryImage({ threadId, target: filePath })
      if (result && !result.ok) throw Error('Import failed')
      if (result) setResolved(result)
      setImportState('idle')
    } catch { setImportState('error') }
  }
  const status = canImport ? t(importState === 'error' ? 'media.importFailed' : 'media.importTemporary')
    : loading || mediaUrl ? '' : isOutsideScope
    ? t('media.outsideScope')
    : resolved?.exists === false ? t('media.fileNotFound') : t('media.previewReadyWhenActive')

  const openLightbox = (): void => {
    if (!mediaUrl) return
    if (gallery) {
      const item: ThreadMediaGalleryItem = {
        id: fullPath || mediaUrl,
        kind,
        name: displayName,
        mediaUrl,
        thumbUrl: resolved?.thumbUrl || mediaUrl,
        previewUrl: resolved?.previewUrl || mediaUrl,
        ...(fullPath ? { fullPath } : {}),
        ...(resolved?.relativePath ? { relativePath: resolved.relativePath } : {}),
        ...(resolved?.sizeBytes !== undefined ? { sizeBytes: resolved.sizeBytes } : {}),
        ...(resolved?.mimeType ? { mimeType: resolved.mimeType } : {}),
        source: 'markdown'
      }
      gallery.openItem(item)
      return
    }
    setLightboxOpen(true)
  }

  const Glyph = isOutsideScope ? ShieldAlert : kind === 'video' ? Film : kind === 'audio' ? Music : ImageIcon
  const description = label && label !== displayName && label !== filePath ? label : undefined
  const details = mediaUrl ? [description, fullPath, formatMediaBytes(resolved?.sizeBytes)] : [displayName, status]

  const inlineVideo = showPreview && kind === 'video' && mediaUrl
  return (
    <>
      {inlineVideo && !thumbnailFailed && (
        <video className={styles.inlineVideo} controls playsInline preload="metadata"
          aria-label={description || displayName} src={mediaUrl} onError={() => setThumbnailFailed(true)} />
      )}
      <Button
        className={styles.reference}
        size="sm"
        variant="ghost"
        data-testid="media-card"
        data-media-kind={kind}
        data-preview={kind === 'image' && showPreview && mediaUrl && !thumbnailFailed ? 'true' : undefined}
        aria-haspopup={mediaUrl ? 'dialog' : undefined}
        aria-label={mediaUrl ? t('media.openItem', { name: [displayName, description].filter(Boolean).join(' · ') }) : undefined}
        aria-busy={loading || importState === 'busy'}
        disabled={(!mediaUrl && !canImport) || importState === 'busy'}
        title={details.filter(Boolean).join(' · ')}
        onClick={canImport ? importImage : openLightbox}
      >
        {kind === 'image' && mediaUrl && !thumbnailFailed ? (
          <img className={styles.thumbnail} src={(showPreview ? resolved?.previewUrl : resolved?.thumbUrl) || mediaUrl} alt="" loading="lazy" decoding="async"
            onError={() => setThumbnailFailed(true)} />
        ) : <Glyph size={15} aria-hidden="true" />}
        <span className={styles.fileName}>{showPreview && description ? description : displayName}</span>
        {inlineVideo && thumbnailFailed && <span className={styles.status}>{t('media.videoFailed')}</span>}
        {status && <span className={styles.status}>{status}</span>}
      </Button>

      {lightboxOpen && mediaUrl && (
        <Suspense fallback={null}>
          <MediaLightbox
            kind={kind}
            mediaUrl={mediaUrl}
            name={displayName}
            fullPath={fullPath}
            sizeBytes={resolved?.sizeBytes}
            width={resolved?.width}
            height={resolved?.height}
            durationSec={resolved?.durationSec}
            onClose={() => setLightboxOpen(false)}
          />
        </Suspense>
      )}
    </>
  )
}
