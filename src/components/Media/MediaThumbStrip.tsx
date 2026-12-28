import { memo, type MouseEvent, type ReactElement } from 'react'
import { Film, Music } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ThreadMediaGalleryItem } from '../../../shared/types/media'
import { Button } from '../../ui'
import { FloatingHoverCard } from './FloatingHoverCard'
import { useThreadMediaGallery } from './ThreadMediaGalleryContext'
import styles from './Media.module.css'

export interface MediaThumbStripProps {
  items: readonly ThreadMediaGalleryItem[]
  className?: string
}

const MAX_THUMBS = 3

function renderHoverPreview(
  item: ThreadMediaGalleryItem,
  position: number,
  total: number,
  isPt: boolean
): ReactElement {
  const countText = isPt ? `${position} de ${total}` : `${position} of ${total}`
  return (
    <div className={styles.hoverPreviewCard}>
      <div className={styles.hoverPreviewStage}>
        {item.kind === 'image' ? (
          <img
            src={item.previewUrl || item.mediaUrl}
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
        <span className={styles.hoverPreviewName} title={item.name}>
          {item.name}
        </span>
        <span className={styles.hoverPreviewCount}>{countText}</span>
      </div>
    </div>
  )
}

export const MediaThumbStrip = memo(function MediaThumbStrip({
  items,
  className
}: MediaThumbStripProps): ReactElement | null {
  const { t, i18n } = useTranslation('thread')
  const isPt = i18n.language === 'pt-BR'
  const gallery = useThreadMediaGallery()

  if (!items.length) return null

  const overflow = Math.max(0, items.length - MAX_THUMBS)
  const startIndex = Math.max(0, items.length - MAX_THUMBS)
  const visible = items.slice(startIndex)

  const handleOpen = (event: MouseEvent, item: ThreadMediaGalleryItem): void => {
    event.preventDefault()
    event.stopPropagation()
    gallery?.openItem(item)
  }

  return (
    <span
      className={className ? `${styles.thumbStrip} ${className}` : styles.thumbStrip}
      data-testid="media-thumb-strip"
      onClick={event => event.stopPropagation()}
    >
      {overflow > 0 && (
        <Button
          variant="ghost"
          size="sm"
          type="button"
          className={styles.thumbOverflow}
          aria-label={t('media.moreItems', { count: overflow })}
          title={t('media.openGallery', { count: items.length })}
          onClick={event => handleOpen(event, items[0])}
        >
          +{overflow}
        </Button>
      )}
      {visible.map((item, idx) => {
        const position = startIndex + idx + 1
        return (
          <FloatingHoverCard
            key={item.id}
            maxWidth={380}
            preferredSide="top"
            testId="media-thumb-hover-card"
            content={() => renderHoverPreview(item, position, items.length, isPt)}
          >
            <Button
              variant="ghost"
              size="sm"
              type="button"
              className={styles.thumbButton}
              aria-label={t('media.openItemPosition', { name: item.name, position, total: items.length })}
              onClick={event => handleOpen(event, item)}
            >
              {item.kind === 'image' ? (
                <img
                  src={item.thumbUrl || item.mediaUrl}
                  alt=""
                  className={styles.thumbImg}
                  loading="lazy" width={160} height={160}
                  decoding="async"
                  draggable={false}
                />
              ) : item.kind === 'video' ? (
                <Film size={12} className={styles.thumbGlyph} aria-hidden="true" />
              ) : (
                <Music size={12} className={styles.thumbGlyph} aria-hidden="true" />
              )}
            </Button>
          </FloatingHoverCard>
        )
      })}
    </span>
  )
})
