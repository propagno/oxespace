import { lazy, Suspense, useState, type ReactElement, type ReactNode } from 'react'
import { Music } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { MediaResolveResult, ThreadMediaGalleryItem } from '../../../shared/types/media'
import { Button } from '../../ui'
import { FloatingHoverCard } from './FloatingHoverCard'
import { useThreadMediaGallery } from './ThreadMediaGalleryContext'
import type { MediaKind } from './mediaTypes'
import styles from './Media.module.css'

const LazyMediaLightbox = lazy(() => import('./MediaLightbox').then(mod => ({ default: mod.MediaLightbox })))

export interface MediaMentionLinkProps {
  resolved: MediaResolveResult
  children: ReactNode
}

function toGalleryItem(resolved: MediaResolveResult): ThreadMediaGalleryItem | null {
  if (!resolved.ok || !resolved.mediaUrl) return null
  if (resolved.kind !== 'image' && resolved.kind !== 'video' && resolved.kind !== 'audio') return null
  return {
    id: resolved.fullPath || resolved.mediaUrl,
    kind: resolved.kind,
    name: resolved.name,
    mediaUrl: resolved.mediaUrl,
    thumbUrl: resolved.thumbUrl || resolved.mediaUrl,
    previewUrl: resolved.previewUrl || resolved.mediaUrl,
    ...(resolved.fullPath ? { fullPath: resolved.fullPath } : {}),
    ...(resolved.relativePath ? { relativePath: resolved.relativePath } : {}),
    ...(resolved.sizeBytes !== undefined ? { sizeBytes: resolved.sizeBytes } : {}),
    ...(resolved.mimeType ? { mimeType: resolved.mimeType } : {}),
    source: 'markdown'
  }
}

export function MediaMentionLink({ resolved, children }: MediaMentionLinkProps): ReactElement {
  const { i18n } = useTranslation()
  const isPt = i18n.language === 'pt-BR'
  const gallery = useThreadMediaGallery()
  const [localOpen, setLocalOpen] = useState(false)

  const item = toGalleryItem(resolved)
  if (!item) return <>{children}</>

  const galleryIdx = gallery?.items.findIndex(
    entry =>
      entry.id === item.id ||
      (item.fullPath && entry.fullPath === item.fullPath) ||
      entry.mediaUrl === item.mediaUrl
  ) ?? -1
  const countLabel =
    gallery && galleryIdx >= 0 && gallery.items.length > 1
      ? (isPt ? `${galleryIdx + 1} de ${gallery.items.length}` : `${galleryIdx + 1} of ${gallery.items.length}`)
      : null

  const handleOpen = (): void => {
    if (gallery) {
      gallery.openItem(item)
    } else {
      setLocalOpen(true)
    }
  }

  return (
    <>
      <FloatingHoverCard
        maxWidth={380}
        preferredSide="top"
        testId="media-mention-hover-card"
        content={() => (
          <div className={styles.hoverPreviewCard}>
            <div className={styles.hoverPreviewStage}>
              {item.kind === 'image' ? (
                <img
                  src={item.previewUrl}
                  alt={item.name}
                  className={styles.hoverPreviewImage}
                  loading="eager"
                  draggable={false}
                />
              ) : item.kind === 'video' ? (
                <video
                  src={item.mediaUrl}
                  muted
                  preload="metadata"
                  className={styles.hoverPreviewVideo}
                />
              ) : (
                <Music size={24} className={styles.thumbGlyph} aria-hidden="true" />
              )}
            </div>
            <div className={styles.hoverPreviewFooter}>
              <span className={styles.hoverPreviewName} title={item.relativePath || item.name}>
                {item.name}
              </span>
              {countLabel && <span className={styles.hoverPreviewCount}>{countLabel}</span>}
            </div>
          </div>
        )}
      >
        <Button
          variant="ghost"
          type="button"
          className={styles.mentionLink}
          data-testid="media-mention-link"
          onClick={handleOpen}
        >
          {children}
        </Button>
      </FloatingHoverCard>

      {localOpen && (
        <Suspense fallback={null}>
          <LazyMediaLightbox
            kind={item.kind as MediaKind}
            mediaUrl={item.mediaUrl}
            name={item.name}
            fullPath={item.fullPath ?? ''}
            sizeBytes={item.sizeBytes}
            onClose={() => setLocalOpen(false)}
          />
        </Suspense>
      )}
    </>
  )
}
