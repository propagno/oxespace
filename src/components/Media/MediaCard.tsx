import { lazy, Suspense, useContext, useEffect, useState, type ReactElement } from 'react'
import { Check, Copy, Film, FolderOpen, Image as ImageIcon, Maximize2, Music, ShieldAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ThreadMediaGalleryItem } from '../../../shared/types/media'
import { Button, IconButton } from '../../ui'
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
  threadId?: string
}

export function MediaCard({ filePath, kind, label, threadId }: MediaCardProps): ReactElement {
  const { t, i18n } = useTranslation('thread')
  const isPt = i18n.language === 'pt-BR'
  const scope = useContext(PathScopeContext)
  const gallery = useThreadMediaGallery()
  const workspaceId = scope?.workspaceId
  const [resolved, setResolved] = useState<ResolvedMediaInfo | null>(null)
  const [loading, setLoading] = useState(true)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [videoOrientation, setVideoOrientation] = useState<'portrait' | 'landscape' | null>(null)
  const bridge = getMediaBridge()

  useEffect(() => {
    if (!bridge?.resolve) {
      setResolved(null)
      setLoading(false)
      return
    }
    let live = true
    setLoading(true)
    setVideoOrientation(null)
    void bridge
      .resolve({ target: filePath, ...(threadId ? { threadId } : {}), ...(workspaceId ? { workspaceId } : {}) })
      .then(info => { if (live) setResolved(info) })
      .catch(() => { if (live) setResolved({ ok: false, exists: false }) })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [bridge, filePath, threadId, workspaceId])

  const displayName = resolved?.name || label || fileBasename(filePath)
  const displayPath = resolved?.relativePath || filePath
  const fullPath = resolved?.fullPath || filePath
  const mediaUrl = resolved?.ok ? resolved.mediaUrl : undefined
  const isOutsideScope = Boolean(resolved?.outsideScope || resolved?.reason === 'outside-scope')
  const isCleanImage = Boolean(!loading && mediaUrl && kind === 'image')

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

  const copyPath = (): void => {
    void navigator.clipboard?.writeText(fullPath).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }

  const FallbackGlyph = kind === 'video' ? Film : kind === 'audio' ? Music : ImageIcon
  const sizeLabel = formatMediaBytes(resolved?.sizeBytes)

  return (
    <>
      <span
        className={isCleanImage ? `${styles.card} ${styles.cardClean}` : styles.card}
        data-testid="media-card"
        data-media-kind={kind}
        {...(kind === 'video' && videoOrientation ? { 'data-media-orientation': videoOrientation } : {})}
      >
        {loading ? (
          <span className={styles.skeletonStage} aria-busy="true" />
        ) : mediaUrl ? (
          kind === 'audio' ? (
            <span className={styles.audioStage}>
              <audio src={mediaUrl} controls preload="metadata" className={styles.audioPlayer} />
            </span>
          ) : (
            <span className={styles.previewStage}>
              {kind === 'image' ? (
                <>
                  <Button
                    variant="ghost"
                    type="button"
                    className={styles.previewButton}
                    aria-label={isPt ? `Ampliar ${displayName}` : `Expand ${displayName}`}
                    onClick={openLightbox}
                  >
                    <img src={mediaUrl} alt={displayName} loading="lazy" className={styles.previewImage} />
                  </Button>
                  <span className={styles.floatingActions}>
                    <IconButton
                      size="sm"
                      label={isPt ? 'Ampliar' : 'Expand'}
                      title={isPt ? 'Ampliar' : 'Expand'}
                      icon={<Maximize2 size={13} aria-hidden="true" />}
                      onClick={openLightbox}
                    />
                    {bridge?.revealInFolder && fullPath && (
                      <IconButton
                        size="sm"
                        label={isPt ? 'Mostrar na pasta' : 'Reveal in folder'}
                        title={isPt ? 'Mostrar na pasta' : 'Reveal in folder'}
                        icon={<FolderOpen size={13} aria-hidden="true" />}
                        onClick={() => void bridge.revealInFolder!(fullPath)}
                      />
                    )}
                    {fullPath && (
                      <IconButton
                        size="sm"
                        label={copied ? (isPt ? 'Caminho copiado' : 'Path copied') : (isPt ? 'Copiar caminho' : 'Copy path')}
                        title={copied ? (isPt ? 'Copiado' : 'Copied') : (isPt ? 'Copiar caminho' : 'Copy path')}
                        icon={copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                        onClick={copyPath}
                      />
                    )}
                  </span>
                </>
              ) : (
                <video
                  src={mediaUrl}
                  controls
                  preload="metadata"
                  className={styles.previewVideo}
                  onLoadedMetadata={event => {
                    const el = event.currentTarget
                    if (el.videoWidth > 0 && el.videoHeight > 0) {
                      setVideoOrientation(el.videoHeight > el.videoWidth ? 'portrait' : 'landscape')
                    }
                  }}
                />
              )}
            </span>
          )
        ) : (
          <span className={styles.fallbackStage}>
            <span className={styles.fallbackIcon} aria-hidden="true">
              {isOutsideScope ? <ShieldAlert size={16} /> : <FallbackGlyph size={16} />}
            </span>
            <span className={styles.fallbackCopy}>
              <strong>
                {isOutsideScope
                  ? (isPt ? 'Fora do escopo permitido' : 'Outside allowed scope')
                  : resolved?.exists === false
                    ? t('media.fileNotFound')
                    : t('media.previewReadyWhenActive')}
              </strong>
              <span>{displayPath}</span>
            </span>
          </span>
        )}

        {isCleanImage ? (
          <span className={styles.footerMinimal}>
            <span className={styles.fileName} title={fullPath || displayName}>{displayName}</span>
            {sizeLabel && <span className={styles.footerMinimalMeta}>{sizeLabel}</span>}
          </span>
        ) : (
          <span className={styles.footer}>
            <span className={styles.meta}>
              <span className={styles.fileName} title={displayName}>{displayName}</span>
              <span className={styles.filePath} title={fullPath}>
                {[displayPath, sizeLabel].filter(Boolean).join(' · ')}
              </span>
            </span>
            <span className={styles.actions}>
              {mediaUrl && kind !== 'audio' && (
                <IconButton
                  size="sm"
                  label={isPt ? 'Ampliar' : 'Expand'}
                  title={isPt ? 'Ampliar' : 'Expand'}
                  icon={<Maximize2 size={13} aria-hidden="true" />}
                  onClick={openLightbox}
                />
              )}
              {bridge?.revealInFolder && fullPath && (
                <IconButton
                  size="sm"
                  label={isPt ? 'Mostrar na pasta' : 'Reveal in folder'}
                  title={isPt ? 'Mostrar na pasta' : 'Reveal in folder'}
                  icon={<FolderOpen size={13} aria-hidden="true" />}
                  onClick={() => void bridge.revealInFolder!(fullPath)}
                />
              )}
              {fullPath && (
                <IconButton
                  size="sm"
                  label={copied ? (isPt ? 'Caminho copiado' : 'Path copied') : (isPt ? 'Copiar caminho' : 'Copy path')}
                  title={copied ? (isPt ? 'Copiado' : 'Copied') : (isPt ? 'Copiar caminho' : 'Copy path')}
                  icon={copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                  onClick={copyPath}
                />
              )}
            </span>
          </span>
        )}
      </span>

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
